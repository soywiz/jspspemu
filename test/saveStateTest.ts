import {Emulator} from "../src/emu/emulator";
import {CpuSpecialAddresses} from "../src/core/cpu/cpu_core";
import {AcceptCallbacks, WaitingThreadInfo} from "../src/global/utils";
import {waitAsync} from "../src/global/async";
import {Stream} from "../src/global/stream";
import {ButtonPreference, PspLanguages, SeekAnchor} from "../src/hle/structs";
import {SceKernelErrors} from "../src/hle/SceKernelErrors";
import {FileOpenFlags} from "../src/hle/vfs/vfs";
import {MemoryVfs} from "../src/hle/vfs/vfs_memory";
import {SyncType} from "../src/core/gpu/gpu_state";
import {GpuOpCodes} from "../src/core/gpu/gpu_opcodes";
import {assert, describe, it} from "./@microtest";

function startEmulator() {
    const emulator = new Emulator();
    emulator.start();
    emulator.context.symbolLookup = { getSymbolAt: () => null };
    return emulator;
}

describe('save states', () => {
    it('restores RAM, VRAM, kernel allocations and a sleeping thread repeatedly', async () => {
        const emulator = startEmulator();
        await assert.catchExceptionAsync(() => emulator.loadState());
        try {
            const context = emulator.context;
            const address = 0x08001000;
            const vram = 0x04000000;
            const memoryView = emulator.memory.getPointerU8Array(address, 1);
            memoryView[0] = 123;
            emulator.memory.sb(vram, 45);
            const partition = context.memoryManager.userPartition;
            const freeMemory = partition.getTotalFreeMemory();
            const thread = context.threadManager.create('sleeper', CpuSpecialAddresses.EXIT_THREAD, 10);
            thread.state.V0 = 321;
            thread.state.fpr_i[2] = 0x7fc01234;
            thread.start();
            thread.suspendUntilDone(new WaitingThreadInfo('sleep', thread, thread.wakeupSleepAsync(AcceptCallbacks.NO), AcceptCallbacks.NO));
            await emulator.saveState();

            for (let attempt = 0; attempt < 2; attempt++) {
                partition.allocateLow(0x1000);
                memoryView[0] = 99;
                emulator.memory.sb(vram, 55);
                emulator.memory.sb(address + 0x1000, 88);
                thread.state.V0 = 50;
                thread.state.fpr_i[2] = 0;
                await thread.wakeupWakeupAsync();
                await thread.waitEndAsync();
                await emulator.loadState();

                assert.equal(memoryView[0], 123);
                assert.equal(emulator.memory.lbu(vram), 45);
                assert.equal(emulator.memory.lbu(address + 0x1000), 0);
                assert.equal(partition.getTotalFreeMemory(), freeMemory);
                assert.equal(thread.state.V0, 321);
                assert.equal(thread.state.fpr_i[2], 0x7fc01234);
                assert.ok(context.threadManager.threads.elements.includes(thread));
                assert.ok(!thread.running && thread.waitingPromise);
            }
        } finally {
            emulator.stop();
        }
        await assert.catchExceptionAsync(() => emulator.loadState());
    });

    it('restarts saved delays and discards timers scheduled after the save', async () => {
        const emulator = startEmulator();
        try {
            const context = emulator.context;
            const manager = context.threadManager;
            const thread = manager.create('delayed', CpuSpecialAddresses.EXIT_THREAD, 10);
            thread.start();
            const delay = thread.delayMicrosecondsAsync(120000);
            thread.suspendUntilDone(new WaitingThreadInfo('delay', thread, delay, AcceptCallbacks.NO));
            await emulator.saveState();
            await thread.waitEndAsync();

            let discarded = false;
            manager.delayUntil(manager.getTime() + 100, () => { discarded = true; });
            await emulator.loadState();
            assert.ok(!delay.settled);
            await Promise.race([
                thread.waitEndAsync(),
                waitAsync(500).then(() => { throw new Error('Saved delay did not complete'); }),
            ]);
            assert.ok(delay.settled);
            assert.equal(discarded, false);
        } finally {
            emulator.stop();
        }
    });

    it('rewinds HLE settings, clocks, random numbers and media state', async () => {
        const emulator = startEmulator();
        try {
            const { moduleManager, rtc, callbackManager } = emulator.context;
            const call = (module: string, name: string) => moduleManager.getByName(module).getByName(name).nativeCall;
            const setLanguage = call('sceImpose', 'sceImposeSetLanguageMode');
            const setClock = call('scePower', 'scePowerSetClockFrequency');
            const initSas = call('sceSasCore', '__sceSasInit');
            const setPause = call('sceSasCore', '__sceSasSetPause');
            const random = call('UtilsForUser', 'sceKernelUtilsMt19937UInt');
            const reserve = call('sceAudio', 'sceAudioChReserve');
            const release = call('sceAudio', 'sceAudioChRelease');
            const callback = call('ThreadManForUser', 'sceKernelCreateCallback')('disc', 0, 13);
            const umdRegister = call('sceUmdUser', 'sceUmdRegisterUMDCallBack');
            const umdUnregister = call('sceUmdUser', 'sceUmdUnRegisterUMDCallBack');

            setLanguage(PspLanguages.SPANISH, ButtonPreference.JAP);
            assert.equal(setClock(90, 160, 80), 0);
            assert.equal(reserve(2, 64, 0), 2);
            assert.equal(initSas(0, 256, 32, 0, 44100), 0);
            setPause(0, 1, true);
            umdRegister(callback);
            rtc.restoreClock(0, 1000000000);
            await emulator.saveState();

            const randomValue = random(emulator.memory, 0);
            setLanguage(PspLanguages.ENGLISH, ButtonPreference.NA);
            setClock(100, 200, 90);
            release(2);
            setPause(0, 1, false);
            umdUnregister(callback);
            call('ThreadManForUser', 'sceKernelDeleteCallback')(callback);
            rtc.restoreClock(0, 3000000000);
            assert.equal(call('sceNetAdhocctl', 'sceNetAdhocctlAddHandler')(0, 0), 1);
            await emulator.loadState();

            assert.equal(emulator.context.config.language, PspLanguages.SPANISH);
            assert.equal(emulator.context.config.buttonPreference, ButtonPreference.JAP);
            assert.equal(call('scePower', 'scePowerGetBusClockFrequencyInt')(), 80);
            assert.equal(call('sceSasCore', '__sceSasGetPauseFlag')(0), 1);
            assert.equal(emulator.audio.playingChannels.elements.length, 1);
            assert.equal(random(emulator.memory, 0), randomValue);
            assert.ok(rtc.getCurrentUnixMilliseconds() < 2000000000);
            assert.equal(call('sceNetAdhocctl', 'sceNetAdhocctlAddHandler')(0, 0), 1);
            call('sceUmdUser', 'sceUmdActivate')(1, 'disc0:');
            assert.equal(callbackManager.get(callback).argument, 13);
            assert.ok(callbackManager.hasPendingCallbacks);
        } finally {
            emulator.stop();
        }
    });

    it('restores open HLE files, their cursors and a semaphore with a waiter', async () => {
        const emulator = startEmulator();
        try {
            const { fileManager, moduleManager, threadManager } = emulator.context;
            const vfs = new MemoryVfs();
            vfs.addFile('/data.bin', Uint8Array.of(10, 20, 30).buffer);
            fileManager.mount('host0', vfs);
            const io = moduleManager.getByName('IoFileMgrForUser');
            const open = io.getByName('sceIoOpen').nativeCall;
            const close = io.getByName('sceIoClose').nativeCall;
            const read = io.getByName('sceIoRead').nativeCall;
            const seek = io.getByName('sceIoLseek32').nativeCall;
            const file = await open('host0:/data.bin', FileOpenFlags.Read, 0);
            assert.equal(seek(file, 1, SeekAnchor.Set), 1);
            const kernel = moduleManager.getByName('ThreadManForUser');
            const thread = threadManager.create('semaphore', CpuSpecialAddresses.EXIT_THREAD, 10);
            const sema = kernel.getByName('sceKernelCreateSema').nativeCall('sema', 0, 0, 1, null);
            const signal = () => kernel.getByName('sceKernelSignalSema').nativeCall(thread, sema, 1);
            thread.start();
            thread.suspendUntilDone(kernel.getByName('sceKernelWaitSemaEx').nativeCall(thread, sema, 1, null));
            await emulator.saveState();

            assert.equal(close(file), 0);
            signal();
            await thread.waitEndAsync();
            kernel.getByName('sceKernelDeleteSema').nativeCall(sema);
            await emulator.loadState();

            const address = 0x08001000;
            assert.equal(await read(file, address, 1), 1);
            assert.equal(emulator.memory.lbu(address), 20);
            assert.ok(!thread.running && thread.waitingPromise);
            assert.equal(kernel.getByName('sceKernelPollSema').nativeCall(thread, sema, 1), SceKernelErrors.ERROR_KERNEL_SEMA_ZERO);
            signal();
            await thread.waitEndAsync();
        } finally {
            emulator.stop();
        }
    });

    it('restores an offline PDP socket and its pending receive', async () => {
        const emulator = startEmulator();
        try {
            const { moduleManager, netManager, threadManager } = emulator.context;
            const adhoc = moduleManager.getByName('sceNetAdhoc');
            const mac = Uint8Array.of(1, 2, 3, 4, 5, 6);
            const port = 9000;
            const pdp = adhoc.getByName('sceNetAdhocPdpCreate').nativeCall(mac, port, 128, 0);
            const thread = threadManager.create('receive', CpuSpecialAddresses.EXIT_THREAD, 10);
            const data = Stream.fromArray([0, 0]);
            const source = new Uint8Array(6);
            const packet = { port, type: 'sceNetAdhocPdpSend', mac, payload: Uint8Array.of(17, 22) };
            const receive = adhoc.getByName('sceNetAdhocPdpRecv').nativeCall;
            thread.start();
            thread.suspendUntilDone(receive(pdp, source, Stream.fromArray([0, 0]), data, Stream.fromArray([0, 0, 0, 0]), 0, 0));
            await emulator.saveState();
            netManager.onmessage(port).dispatch(packet);
            await thread.waitEndAsync();
            assert.equal(data.position, 2);
            adhoc.getByName('sceNetAdhocPdpDelete').nativeCall(pdp, 0);
            await emulator.loadState();

            assert.equal(data.position, 0);
            assert.equal(source[0], 0);
            netManager.onmessage(port).dispatch(packet);
            await thread.waitEndAsync();
            assert.equal(source[0], 1);
            assert.equal(data.toUInt8Array()[1], 22);
        } finally {
            emulator.stop();
        }
    });

    it('restores a draw sync waiting for multiple stalled GE lists', async () => {
        const emulator = startEmulator();
        try {
            const { gpu, memory, moduleManager, threadManager } = emulator.context;
            let frames = 0;
            emulator.onDrawBatches.add(() => {
                frames++;
                gpu.sync();
            });
            const ge = moduleManager.getByName('sceGe_user');
            const enqueue = ge.getByName('sceGeListEnQueue').nativeCall;
            const setStall = ge.getByName('sceGeListUpdateStallAddr').nativeCall;
            const list1 = 0x08001200, list2 = 0x08001300;
            memory.sw(list1, GpuOpCodes.END << 24);
            memory.sw(list2, GpuOpCodes.END << 24);
            const first = enqueue(list1, list1, 0, null);
            const second = enqueue(list2, list2, 0, null);
            setStall(first, list1);
            setStall(second, list2);

            const thread = threadManager.create('gpu sync', CpuSpecialAddresses.EXIT_THREAD, 10);
            const sync = ge.getByName('sceGeDrawSync').nativeCall(SyncType.WaitForCompletion);
            thread.start();
            thread.suspendUntilDone(sync);
            await emulator.saveState();

            for (let attempt = 1; attempt <= 2; attempt++) {
                setStall(first, 0);
                await gpu.listSync(first, SyncType.WaitForCompletion);
                assert.equal(frames, attempt - 1);
                setStall(second, 0);
                await thread.waitEndAsync();
                assert.equal(frames, attempt);
                await emulator.loadState();
                assert.ok(!thread.running && thread.waitingPromise);
            }
        } finally {
            emulator.stop();
        }
    });
});
