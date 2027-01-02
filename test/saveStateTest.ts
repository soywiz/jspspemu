import {readFileSync} from "node:fs";
import {MipsAssembler} from "../src/core/cpu/cpu_assembler";
import {type CpuBackend, CpuSpecialAddresses, NativeFunction} from "../src/core/cpu/cpu_core";
import {CpuExecutor} from "../src/core/cpu/cpu_executor";
import {WasmRegionCompiler} from "../src/core/cpu/cpu_wasm_blocks";
import {GpuOpCodes} from "../src/core/gpu/gpu_opcodes";
import {PrimitiveType, SyncType} from "../src/core/gpu/gpu_state";
import {PspInterrupts} from "../src/core/interrupt";
import {allocateWorkerRam, create as createMemory, createSharedMemory, Memory} from "../src/core/memory";
import {Emulator} from "../src/emu/emulator";
import {GeListClient} from "../src/emu/ge_list_client";
import {GeListMailbox, type GeListRequest} from "../src/emu/ge_list_protocol";
import {decodeState, encodeState, StateBindings} from "../src/emu/persistent_state";
import {SaveState} from "../src/emu/save_state";
import {VagSoundSource} from "../src/format/vag";
import {waitAsync} from "../src/global/async";
import {registerStateCallback, restoreStateCallback} from "../src/global/state_callback";
import {MemoryAsyncStream, Stream} from "../src/global/stream";
import {AcceptCallbacks, CpuBreakException, Microtask, PromiseFast, WaitingThreadInfo} from "../src/global/utils";
import {sceLibFont} from "../src/hle/module/sceLibFont";
import {sceNetAdhoc} from "../src/hle/module/sceNetAdhoc";
import {sceImpose} from "../src/hle/module/sceImpose";
import {SceKernelErrors} from "../src/hle/SceKernelErrors";
import {sceReg} from "../src/hle/module/sceReg";
import {sceUmdUser} from "../src/hle/module/sceUmdUser";
import {Uri} from "../src/hle/manager/file";
import {ModuleWrapper} from "../src/hle/manager/module";
import {KernelWaitQueue} from "../src/hle/manager/waitqueue";
import {ThreadManForUser} from "../src/hle/module/threadman/ThreadManForUser";
import {ThreadManForUser as ThreadTls} from "../src/hle/module/threadman/ThreadManForUser_tls";
import {FileOpenFlags} from "../src/hle/vfs/vfs";
import {MemoryVfs} from "../src/hle/vfs/vfs_memory";
import {StorageVfs} from "../src/hle/vfs/vfs_storage";
import {assert, describe, it} from "./@microtest";
import {syscallFixture} from "./hle/syscallFixture";

const addToCounter = registerStateCallback('test.saveState.add', (counter: {value: number}, amount: number) => {
    counter.value += amount;
});

function freshHleRuntime() {
    const emulator = new Emulator(createMemory());
    emulator.start();
    emulator.display.pauseHostTimers();
    emulator.controller.pauseHostSampling();
    const context = emulator.context;
    const manager = context.moduleManager;
    const bindings = new StateBindings(context, emulator['stateReferences']());
    manager.onModuleInitialized.add((name, module) => bindings.bindHleModule(name, module));
    return {emulator, context, manager, bindings};
}

function replaceStateHeader(data: ArrayBuffer, metadata: unknown, length: number) {
    const header = new TextEncoder().encode(JSON.stringify(metadata));
    const payload = new Uint8Array(data, 4 + length);
    const result = new Uint8Array(4 + header.length + payload.length);
    new DataView(result.buffer).setUint32(0, header.length, true);
    result.set(header, 4);
    result.set(payload, 4 + header.length);
    return result.buffer;
}

describe('save states', () => {
    it('holds the guest clock and VBlank while the player is paused', async () => {
        const emulator = new Emulator(createMemory());
        emulator.start();
        const {clock} = emulator.context.threadManager;
        let vblanks = 0;
        emulator.display.vblank.add(() => vblanks++);
        try {
            await waitAsync(40);
            assert.ok(vblanks > 0);
            emulator.setPaused(true);
            emulator.setPaused(true);
            let timerFired = false;
            clock.schedule(500, () => { timerFired = true; });
            const pausedTime = clock.eventMicroseconds;
            const pausedVblanks = vblanks;
            await waitAsync(60);
            assert.equal(clock.eventMicroseconds, pausedTime);
            assert.equal(vblanks, pausedVblanks);
            assert.equal(timerFired, false);

            const releaseSnapshot = emulator.context.threadManager.pauseForSnapshot();
            emulator.setPaused(false);
            await waitAsync(30);
            assert.equal(vblanks, pausedVblanks);
            releaseSnapshot();
            await waitAsync(40);
            assert.ok(vblanks > pausedVblanks);
            assert.equal(timerFired, true);

            emulator.setPaused(true);
            emulator.stop();
            emulator.setPaused(false);
            await waitAsync(30);
            assert.equal(emulator.context.threadManager.running, false);
        } finally {
            emulator.stop();
        }
    });

    it('keeps fast-forward local to the player and waits for submitted draws before advancing an idle clock', () => {
        const {emulator, context, bindings} = freshHleRuntime();
        const clock = context.threadManager.clock;
        try {
            clock.leaveIdle();
            emulator.setFastForward(true);
            const state = encodeState(context, bindings, 'test', 0, false);
            emulator.setFastForward(false);
            decodeState(state, bindings, 'test');
            assert.equal(clock.fastForward, false);
            emulator.setFastForward(true);
            const before = clock.microseconds;
            let fired = false;
            clock.schedule(1, () => { fired = true; });
            emulator.gpu['wv'].value = false;
            clock.idle();
            assert.equal(clock.microseconds, before);
            emulator.gpu.sync();
            clock.idle();
            assert.equal(clock.cyclesUntilDeadline, 0);
            clock.runDue();
            assert.equal(fired, true);
        } finally {
            emulator.stop();
        }
    });

    it('holds idle fast-forward for a VBlank draw on the GE worker until it finishes or needs the guest', async () => {
        const {emulator, context} = freshHleRuntime();
        const {threadManager} = context;
        const {clock} = threadManager;
        const resumeDispatch = threadManager.pauseForSnapshot();
        const eventOccurred = threadManager.eventOcurred;
        let wakes = 0;
        threadManager.eventOcurred = () => {
            wakes++;
            eventOccurred.call(threadManager);
        };
        const {gpu} = context;
        const mailbox = GeListMailbox.create();
        let sequence = 0;
        const port = {
            onmessage: null as MessagePort['onmessage'], onmessageerror: null,
            postMessage(request: GeListRequest) {
                if (request.kind === 'command') mailbox.publish(request.sequence, 0);
                if (request.kind === 'wait') sequence = request.sequence;
            },
            close() {},
        };
        const client = new GeListClient(port, mailbox, gpu, context.memory, error => { throw error; });
        const reply = (kind: 'waitDone' | 'waitNeedsGuest') => port.onmessage!.call(port as unknown as MessagePort,
            new MessageEvent('message', {data: {kind, sequence, result: 0}}));
        const vblank = gpu.interrupts.get(PspInterrupts.PSP_VBLANK_INT).get(0);
        vblank.enabled = true;
        vblank.onEnter = () => client.listEnqueue(Memory.MAIN_OFFSET + 0x100, 0, -1, null);
        try {
            context.setGeBackend(client);
            clock.leaveIdle();
            emulator.setFastForward(true);
            for (const needsGuest of [false, true]) {
                gpu.interrupts.enqueue(vblank);
                const pending = client.drawSync(SyncType.WaitForCompletion);
                if (typeof pending === 'number') throw new Error('Expected the remote draw wait');
                assert.equal(client.isHostOnlySync(pending), false);
                assert.equal(gpu.renderPending, false);
                const before = clock.microseconds;
                clock.schedule(1, () => {});
                clock.idle();
                assert.equal(clock.microseconds, before);

                const wakesBeforeReply = wakes;
                reply(needsGuest ? 'waitNeedsGuest' : 'waitDone');
                assert.equal(wakes, wakesBeforeReply + 1);
                assert.equal(pending.settled, !needsGuest);
                clock.idle();
                assert.equal(clock.cyclesUntilDeadline, 0);
                assert.equal(clock.runDue(), true);
                if (needsGuest) reply('waitDone');
                assert.equal(await pending, 0);
            }
        } finally {
            client.close();
            emulator.stop();
            threadManager.eventOcurred = eventOccurred;
            resumeDispatch();
        }
    });

    it('packs adjacent nonzero pages into runs and keeps zero gaps and a partial tail intact', () => {
        const page = 4096;
        const buffer = new SharedArrayBuffer(256 * page + 12);
        const root = {buffer}, bindings = new StateBindings(root, {});
        const words = new Uint32Array(buffer);
        // Put the only set bit of each page in a different lane of its last eight words.
        for (let lane = 0; lane < 8; lane++) words[(lane + 1) * page / 4 - 8 + lane] = 0x80000000;
        words[255 * page / 4] = 42;
        words[words.length - 1] = 71;
        const expected = words.slice();
        const data = encodeState(root, bindings, 'sparse', 0, false);
        const length = new DataView(data).getUint32(0, true);
        const header = JSON.parse(new TextDecoder().decode(new Uint8Array(data, 4, length)));
        const pages = header.nodes.find((node: {kind: string}) => node.kind === 'buffer').pages;
        assert.equal(JSON.stringify(pages), JSON.stringify([[0, 8 * page], [255 * page, page + 12]]));
        words.fill(0xffffffff);
        decodeState(data, bindings, 'sparse').restore();
        assert.ok(words.every((word, i) => word === expected[i]));
    });

    it('exchanges worker saves with page-aligned shared Wasm memory and preserves host scratch bytes', () => {
        const ramSize = 4096;
        const legacy = createSharedMemory(undefined, ramSize);
        const pages = Math.ceil(legacy.buffer.byteLength / 65536);
        const wasm = new WebAssembly.Memory({initial: pages, maximum: pages, shared: true});
        const shared = createSharedMemory(wasm, ramSize);
        const ge = createSharedMemory(structuredClone(wasm), ramSize);
        const save = (buffer: SharedArrayBuffer) => {
            const root = {buffer};
            return encodeState(root, new StateBindings(root, {}), 'worker', 0, false);
        };
        const load = (buffer: SharedArrayBuffer, data: ArrayBuffer) =>
            decodeState(data, new StateBindings({buffer}, {}), 'worker').restore();
        const scratch = new Uint8Array(shared.buffer, legacy.buffer.byteLength);
        scratch.fill(0x5a);
        const last = Memory.MAIN_OFFSET + ramSize - 4;
        legacy.memory.setDataCacheEnabled(false);
        legacy.memory.sw(last, 123);
        load(shared.buffer, save(legacy.buffer));
        assert.equal(ge.memory.readGeWord(last >>> 2), 123);
        assert.ok(scratch.every(byte => byte === 0x5a));
        shared.memory.setDataCacheEnabled(false);
        shared.memory.sw(last, 456);
        const saved = save(shared.buffer);
        scratch.fill(0xa5);
        load(shared.buffer, saved);
        assert.ok(scratch.every(byte => byte === 0xa5));
        load(legacy.buffer, saved);
        assert.equal(legacy.memory.lw(last), 456);
    });

    it('loads one persisted slot through the dynarec, Wasm and interpreter', async () => {
        const id = 'PORTABLE00001', executable = Uint8Array.of(1, 2, 3).buffer;
        const root = 'PSP/SAVESTATES/', address = 0x08001000;
        const backends: readonly CpuBackend[] = ['javascript', 'wasm', 'interpreter', 'javascript'];
        let file = '', commonPath = '', bytes: ArrayBuffer | undefined;
        for (const [index, backend] of backends.entries()) {
            const memory = backend === 'wasm' ? createMemory() : createSharedMemory(allocateWorkerRam(backend === 'javascript')).memory;
            const emulator = new Emulator(memory);
            emulator.cpuConfig.backend = backend;
            emulator.persistSaveStates = true;
            emulator.start();
            try {
                emulator.context.symbolLookup = {getSymbolAt: () => null};
                emulator.context.gameId = id;
                await emulator['preparePersistedState'](executable);
                const card = emulator['storageVfs'];
                const {game} = emulator['persistentState']!;
                const current = emulator.context.threadManager['rootCpuState'];
                if (bytes) {
                    await card.replaceFilesAsync([{path: file, data: bytes}]);
                    await emulator.refreshStateSlots();
                    assert.ok(emulator.hasStateInSlot(4));
                    await emulator.loadState(4);
                    assert.equal(emulator.cpuConfig.backend, backend);
                    assert.equal((current.PC >>> 0), address);
                    assert.equal(current.getGPR(2), index);
                    assert.equal(current.fpr_i[3] >>> 0, 0x7fc01234);
                    assert.equal(current.vfpr_i[37] >>> 0, 0x80000000);
                    assert.equal(memory.lw(address), 0x24420001);
                    CpuExecutor.executeAtPC(current);
                    assert.equal(current.getGPR(2), index + 1);
                    if (backend === 'interpreter') {
                        await emulator.loadState(4);
                        CpuExecutor.executeAtPCAsync(current);
                        assert.equal(current.getGPR(2), index + 1);
                    }
                } else {
                    memory.sw(address, 0x24420001); // addiu v0, v0, 1
                    memory.sw(address + 4, 0x03e00008); // jr ra
                    memory.sw(address + 8, 0);
                    memory.sw(address + 12, 0x24420010); // addiu v0, v0, 16
                    memory.sw(address + 16, 0x03e00008); // jr ra
                    memory.sw(address + 20, 0);
                    current.RA = CpuSpecialAddresses.EXIT_INTERRUPT;
                    current.setGPR(2, 1);
                    current.fpr_i[3] = 0x7fc01234;
                    current.vfpr_i[37] = 0x80000000;
                }
                current.setPC(address);
                // Older compiled states could keep an unrelated next PC at a sequential boundary.
                if (backend === 'wasm') current.nPC = address + 12;
                await emulator.saveState(4);
                const saved = root + id + '/' + game + '-slot-4.state';
                commonPath ||= saved;
                assert.equal(saved, commonPath);
                bytes = await card.readAllAsync(saved);
                if (index === 0) {
                    // The initial source still uses the per-backend name in its header and on disk.
                    const length = new DataView(bytes).getUint32(0, true);
                    const metadata = JSON.parse(new TextDecoder().decode(new Uint8Array(bytes, 4, length)));
                    metadata.game += '-javascript';
                    bytes = replaceStateHeader(bytes, metadata, length);
                    file = root + id + '/' + game + '-javascript-slot-4.state';
                } else file = saved;
            } finally {
                emulator.stop();
            }
        }
    });

    for (const shared of [false, true]) it(`loads legacy Wasm ${shared ? 'thread registers' : 'RAM'} with another backend`, () => {
        const source = new Emulator(shared ? createSharedMemory().memory : createMemory());
        const destination = freshHleRuntime();
        source.cpuConfig.backend = 'wasm';
        source.start();
        source.display.pauseHostTimers();
        source.controller.pauseHostSampling();
        try {
            const address = 0x08001000;
            const sourceState = source.context.threadManager['rootCpuState'];
            source.memory.sw(address, 0x13572468);
            sourceState.setGPR(2, 0x02468135);
            if (shared) {
                const registers = new WebAssembly.Memory({initial: 1, maximum: 1});
                const gpr = new Int32Array(registers.buffer, 0, 32);
                gpr[2] = sourceState.getGPR(2);
                // Older constructors created the Wasm memory before either register view.
                Reflect.deleteProperty(sourceState, 'gpr');
                Reflect.deleteProperty(sourceState, 'gpr_f');
                Object.assign(sourceState, {wasmRegisters: registers, gpr, gpr_f: new Float32Array(registers.buffer, 0, 32)});
            } else {
                Object.defineProperty(source.memory, 'wasmLayout', {value: source.memory.wasmLayout, configurable: true, enumerable: true});
                Object.assign(source.memory, {triedWasmMemory: true});
            }
            const bindings = new StateBindings(source.context, source['stateReferences']());
            let data = encodeState(source.context, bindings, 'portable-wasm', 0, false);
            if (!shared) {
                // Old files declared the full page-aligned RAM length, even when its tail was entirely zero.
                const length = new DataView(data).getUint32(0, true);
                const metadata = JSON.parse(new TextDecoder().decode(new Uint8Array(data, 4, length)));
                const memory = metadata.nodes.find((node: {properties?: [string, unknown][]}) =>
                    node.properties?.some(([key]) => key === 'wasmLayout'));
                const [, [bufferId]] = memory.properties.find(([key]: [string]) => key === 'buffer');
                const buffer = metadata.nodes[bufferId];
                buffer.size = Math.ceil(buffer.size / 65536) * 65536;
                data = replaceStateHeader(data, metadata, length);
            }
            destination.emulator.cpuConfig.backend = 'interpreter';
            const checkpoint = decodeState(data, destination.bindings, 'portable');
            checkpoint.restore();
            const restored = destination.context.threadManager['rootCpuState'];
            assert.equal(restored.config.backend, 'interpreter');
            assert.equal(restored.getGPR(2), 0x02468135);
            assert.equal(destination.emulator.memory.lw(address), 0x13572468);
            assert.equal(destination.emulator.memory.wasmLayout, undefined);
        } finally {
            source.stop();
            destination.emulator.stop();
        }
    });

    it('restores scheduler counters when only the saving launch polled them before binding', () => {
        const original = freshHleRuntime(), restored = freshHleRuntime();
        try {
            original.context.threadManager.clock.leaveIdle();
            restored.context.threadManager.clock.leaveIdle();
            original.context.threadManager.systemCounters.threadSwitches = 41;
            const bindings = new StateBindings(original.context, original.emulator['stateReferences']());
            const bytes = encodeState(original.context, bindings, 'counters', 0, false);
            decodeState(bytes, restored.bindings, 'counters').restore();
            assert.equal(restored.context.threadManager.systemCounters.threadSwitches, 41);
        } finally {
            original.emulator.stop();
            restored.emulator.stop();
        }
    });

    it('resumes an in-progress Media Engine boot and preserves AAC mode in portable states', () => {
        const source = freshHleRuntime(), restored = freshHleRuntime();
        try {
            const mailbox = 0xbfc00700, params = 0x08830000;
            const manager = source.context.threadManager;
            manager.clock.leaveIdle();
            const bootThread = manager.create('Media Engine boot', 0, 0x20, 0x2000);
            const {call, memory} = syscallFixture(false, source.context, bootThread.state);
            memory.sw(params + 0x28, 44100);
            memory.sb(params + 0x2c, 1);
            assert.equal(call('sceMeCore_driver', 0x5DFF5C50, 3), 0);
            assert.equal(memory.lw(mailbox), 0);
            const bytes = encodeState(source.context, source.bindings, 'me-boot', 0, false, undefined,
                source.manager.initializedModules);

            restored.emulator.cpuConfig.backend = 'wasm';
            restored.manager.getByName('sceMeCore_driver');
            decodeState(bytes, restored.bindings, 'me-boot').restore();
            const {threadManager, memory: restoredMemory} = restored.context;
            const {clock} = threadManager;
            assert.equal(restoredMemory.lw(mailbox), 0);
            clock.advanceMicroseconds(4000);
            while (clock.runDue()) { }
            assert.equal(restoredMemory.lw(mailbox), -4);
            const thread = threadManager.create('restored AAC init', 0, 0x20, 0x2000);
            const guest = syscallFixture(false, restored.context, thread.state);
            guest.call('sceAudiocodec', 0x5B37EB1D, params, 0x1003);
            clock.advanceMicroseconds(4000);
            while (clock.runDue()) { }
            Microtask.execute();
            assert.equal(thread.state.V0, 0);
        } finally {
            source.emulator.stop();
            restored.emulator.stop();
        }
    });

    it('keeps new HLE libraries and driver aliases when loading a state from an earlier build', () => {
        const original = freshHleRuntime(), restored = freshHleRuntime();
        try {
            delete original.manager['names']['sceAdler'];
            delete original.manager['aliases']['sceRtc_driver'];
            for (const key of ['aliasNids', 'aliasWrappers', 'reexports']) Reflect.deleteProperty(original.manager, key);
            class ExtraRtcProvider {}
            restored.manager.registerModule({sceRtc: ExtraRtcProvider});
            original.context.threadManager.clock.leaveIdle();
            restored.context.threadManager.clock.leaveIdle();
            const bytes = encodeState(original.context, original.bindings, 'libraries', 0, false);
            decodeState(bytes, restored.bindings, 'libraries').restore();
            assert.equal(restored.manager.getByName('sceAdler').getByNid(0x9702EF11).name, 'sceAdler32');
            assert.ok(restored.manager.getByName('sceRtc_driver') === restored.manager.getByName('sceRtc'));
            assert.ok(restored.manager.getByName('sceRtc').getInstance(ExtraRtcProvider));
            assert.ok(restored.manager.getByName('sceNet_lib').getByNid(0xD8722983) ===
                restored.manager.getByName('sceNet').getByNid(0xD8722983));
            assert.ok(restored.manager.getByName('sceSuspendForKernel').getByNid(0xA14F40B2) ===
                restored.manager.getByName('sceSuspendForUser').getByNid(0xA14F40B2));
        } finally {
            original.emulator.stop();
            restored.emulator.stop();
        }
    });

    it('loads older saves with a retired HLE provider in the registration catalog', async () => {
        const original = freshHleRuntime(), restored = freshHleRuntime();
        try {
            class RetiredNpProvider {}
            original.manager.registerModule({sceNp: RetiredNpProvider});
            const bindings = new StateBindings(original.context, original.emulator['stateReferences']());
            original.context.threadManager.clock.leaveIdle();
            restored.context.threadManager.clock.leaveIdle();
            const bytes = encodeState(original.context, bindings, 'catalog', 0, false);
            decodeState(bytes, restored.bindings, 'catalog').restore();
            const np = restored.manager.getByName('sceNp');
            assert.equal(np.getByNid(0x4B5C71C8).name, 'sceNpGetOnlineId');
            assert.equal(np.getInstance(RetiredNpProvider), undefined);

            // A guest object outside the catalog still needs its live reference.
            Reflect.set(original.context, 'providerReference', RetiredNpProvider);
            const required = encodeState(original.context, bindings, 'catalog', 0, false);
            const error = await assert.catchExceptionAsync(() => decodeState(required, restored.bindings, 'catalog'));
            assert.equal(error.message, 'Invalid or incompatible save state.');
        } finally {
            original.emulator.stop();
            restored.emulator.stop();
        }
    });

    it('restores Matching2 context IDs and their pool allocations', () => {
        const original = freshHleRuntime(), restored = freshHleRuntime();
        try {
            const title = 0x08930000, passphrase = title + 0x10, output = title + 0x90;
            const stat = output + 4;
            const guest = syscallFixture(false, original.context);
            const np = (nid: number, ...args: number[]) => guest.call('sceNpMatching2', nid, ...args);
            const capture = () => np(0x5030CC53, title, passphrase, output, 0);
            assert.equal(np(0x2E61F6E1, 0x420, 0x20, 0, 0x4000), 0);
            assert.equal(capture(), 0);
            assert.equal(capture(), 0);
            assert.equal(guest.memory.lhu(output), 2);
            assert.equal(np(0x3DE70241, 1), 0);

            restored.manager.getByName('sceNpMatching2');
            original.context.threadManager.clock.leaveIdle();
            restored.context.threadManager.clock.leaveIdle();
            const data = encodeState(original.context, original.bindings, 'matching2', 0, false);
            decodeState(data, restored.bindings, 'matching2').restore();

            const {memory, call} = syscallFixture(false, restored.context);
            assert.equal(call('sceNpMatching2', 0x22F38DAF, stat), 0);
            assert.equal(memory.lwu(stat + 4), 0x88);
            assert.equal(memory.lwu(stat + 8), 0x3bc);
            assert.equal(call('sceNpMatching2', 0x5030CC53, title, passphrase, output, 0), 0);
            assert.equal(memory.lhu(output), 1);
            assert.equal(call('sceNpMatching2', 0x3DE70241, 2), 0);
            assert.equal(call('sceNpMatching2', 0x3DE70241, 1), 0);
            assert.equal(call('sceNpMatching2', 0x22F38DAF, stat), 0);
            assert.equal(memory.lwu(stat + 4), 0x88);
            assert.equal(memory.lwu(stat + 8), 0x400);
        } finally {
            original.emulator.stop();
            restored.emulator.stop();
        }
    });

    it('resumes saved UMD waiters from before the MediaMan event flag', () => {
        const original = freshHleRuntime(), restored = freshHleRuntime();
        try {
            const {threadManager} = original.context;
            const module = original.manager.getByName('sceUmdUser');
            const umd = module.getInstance(sceUmdUser)!;
            const waiters = new KernelWaitQueue<number>(umd, 'sceUmdWaitDriveStat');
            Reflect.set(umd, 'waiters', waiters);
            const savedBindings = new StateBindings(original.context, original.emulator['stateReferences']());
            savedBindings.bindHleModule('sceUmdUser', module);
            const thread = threadManager.create('Saved UMD waiter', CpuSpecialAddresses.EXIT_THREAD, 10);
            thread.id = threadManager.threadUids.allocate(thread);
            thread.start();
            const changed = 0x04;
            const wait = waiters.wait(thread, changed, null, AcceptCallbacks.NO, {
                resume: sceUmdUser['resumeStatWait']({umd, state: changed}),
            });
            assert.ok(wait instanceof WaitingThreadInfo);
            thread.suspendUntilDone(wait as WaitingThreadInfo<number>);

            const restoredUmd = restored.manager.getByName('sceUmdUser').getInstance(sceUmdUser)!;
            const restoredWaiters = restoredUmd['waiters'];
            original.context.threadManager.clock.leaveIdle();
            restored.context.threadManager.clock.leaveIdle();
            const bytes = encodeState(original.context, savedBindings, 'umd-wait', 0, false);
            decodeState(bytes, restored.bindings, 'umd-wait').restore();

            const restoredThread = restored.context.threadManager.threadUids.get(thread.id)!;
            assert.ok(restoredThread.waitingPromise);
            assert.equal(restoredUmd['waiters'], restoredWaiters);
            restoredUmd.updateDriveStatus(changed, true);
            assert.ok(restoredThread.running && !restoredThread.waitingPromise);
            assert.equal(restoredThread.state.V0, 0);
        } finally {
            original.emulator.stop();
            restored.emulator.stop();
        }
    });

    it('updates and cancels UMD waits after loading a state without the legacy queue', () => {
        const original = freshHleRuntime(), restored = freshHleRuntime();
        try {
            const umd = original.manager.getByName('sceUmdUser').getInstance(sceUmdUser)!;
            Reflect.set(umd, 'waiters', undefined);
            const restoredUmd = restored.manager.getByName('sceUmdUser').getInstance(sceUmdUser)!;
            original.context.threadManager.clock.leaveIdle();
            restored.context.threadManager.clock.leaveIdle();
            const bytes = encodeState(original.context, original.bindings, 'umd-event-flag', 0, false);
            decodeState(bytes, restored.bindings, 'umd-event-flag').restore();

            const changed = 0x04;
            restoredUmd.updateDriveStatus(changed, true);
            assert.equal(restoredUmd.sceUmdGetDriveStat() & changed, changed);
            assert.equal(restoredUmd.sceUmdCancelWaitDriveStat(), 0);
        } finally {
            original.emulator.stop();
            restored.emulator.stop();
        }
    });

    it('restores legacy registry handles and initializes new impose settings in earlier saves', () => {
        const original = freshHleRuntime(), restored = freshHleRuntime();
        try {
            const registry = original.manager.getByName('sceReg').getInstance(sceReg)!;
            for (const key of ['system', 'profiles', 'registries', 'nextRegistryHandle']) Reflect.deleteProperty(registry, key);
            Reflect.set(registry, 'categories', new Map([[17, {guide_page: 1}]]));
            const impose = original.manager.getByName('sceImpose').getInstance(sceImpose)!;
            Reflect.deleteProperty(impose, 'changes');
            Reflect.deleteProperty(impose, 'parameters');
            Reflect.deleteProperty(impose, 'status');
            delete original.manager['names']['sceImpose_driver'];
            original.manager.registerAlias('sceImpose_driver', 'sceImpose');
            const modules = original.manager.initializedModules;
            modules.forEach(name => restored.manager.getByName(name));
            const powerDevice = restored.context.powerDevice;
            assert.ok(powerDevice);
            original.context.threadManager.clock.leaveIdle();
            restored.context.threadManager.clock.leaveIdle();
            const bytes = encodeState(original.context, original.bindings, 'registry-and-impose', 0, false, undefined, modules);
            decodeState(bytes, restored.bindings, 'registry-and-impose').restore();
            assert.equal(restored.context.powerDevice, powerDevice);

            const output = Stream.fromSize(4);
            const restoredRegistry = restored.manager.getByName('sceReg').getInstance(sceReg)!;
            assert.equal(restoredRegistry.sceRegGetKeyValue(17, 0, output, 4), 0);
            assert.equal(output.sliceFrom(0).readInt32(), 1);
            assert.equal(restoredRegistry.sceRegOpenRegistry(null, 2, Stream.fromSize(4)), 0);
            const restoredImpose = restored.manager.getByName('sceImpose').getInstance(sceImpose)!;
            assert.equal(restoredImpose.sceImposeChanges(), 0);
            assert.equal(restoredImpose.sceImposeGetParam(1), 30);
            const thread = restored.context.threadManager.create('Legacy impose status', 0, 0x20, 0x2000);
            const {call} = syscallFixture(false, restored.context, thread.state);
            assert.equal(call('sceImpose_driver', 0xB3EAE8F0), 0);
            assert.equal(call('sceImpose_driver', 0xBB12F974, 4), 0);
            assert.equal(call('sceVshBridge', 0xCA719C34), 4);
        } finally {
            original.emulator.stop();
            restored.emulator.stop();
        }
    });

    it('restores the shared impose status in a fresh runtime', () => {
        const original = freshHleRuntime(), restored = freshHleRuntime();
        try {
            const thread = original.context.threadManager.create('Saved impose status', 0, 0x20, 0x2000);
            const {call} = syscallFixture(false, original.context, thread.state);
            assert.equal(call('sceVshBridge', 0x4E4E4DA3, 4), 0);
            original.context.threadManager.clock.leaveIdle();
            restored.context.threadManager.clock.leaveIdle();
            const modules = original.manager.initializedModules;
            modules.forEach(name => restored.manager.getByName(name));
            const bytes = encodeState(original.context, original.bindings, 'impose-status', 0, false, undefined, modules);
            decodeState(bytes, restored.bindings, 'impose-status').restore();

            const reader = restored.context.threadManager.create('Restored impose status', 0, 0x20, 0x2000);
            const guest = syscallFixture(false, restored.context, reader.state);
            assert.equal(guest.call('sceImpose_driver', 0xB3EAE8F0), 4);
            assert.equal(guest.call('sceVshBridge', 0xCA719C34), 4);
        } finally {
            original.emulator.stop();
            restored.emulator.stop();
        }
    });

    it('restores kernel TLS slots and their thread-owned memory in a fresh runtime', () => {
        const original = freshHleRuntime(), restored = freshHleRuntime();
        try {
            const {threadManager, memory} = original.context;
            const owner = threadManager.create('Saved KTLS', 0, 0x20);
            owner.id = threadManager.threadUids.allocate(owner);
            const tls = original.manager.getByName('ThreadManForKernel').getInstance(ThreadTls)!;
            const id = tls.sceKernelAllocateKTLS(owner.state, 32, 0, 0);
            const address = tls.sceKernelGetKTLS(owner, id);
            assert.ok(address !== 0);
            memory.sw(address, 0x12345678);
            const modules = original.manager.initializedModules;
            modules.forEach(name => restored.manager.getByName(name));
            threadManager.clock.leaveIdle();
            restored.context.threadManager.clock.leaveIdle();

            const bytes = encodeState(original.context, original.bindings, 'kernel-tls', 0, false, undefined, modules);
            decodeState(bytes, restored.bindings, 'kernel-tls').restore();
            const restoredOwner = restored.context.threadManager.threadUids.get(owner.id)!;
            const restoredTls = restored.manager.getByName('ThreadManForKernel').getInstance(ThreadTls)!;
            assert.equal(restoredTls.sceKernelGetKTLS(restoredOwner, id), address);
            assert.equal(restored.context.memory.lwu(address), 0x12345678);
            restoredOwner.delete();
            assert.equal(restoredTls.sceKernelFreeKTLS(id), 0);
        } finally {
            original.emulator.stop();
            restored.emulator.stop();
        }
    });

    it('restores custom kernel UID objects and their type links in a fresh runtime', () => {
        const original = freshHleRuntime(), restored = freshHleRuntime();
        try {
            const source = syscallFixture(false, original.context);
            const library = 'SysMemForKernel';
            const name = 0x08830000, result = name + 32;
            source.memory.getPointerStream(name, 32)!.writeStringz('Custom');
            assert.equal(source.call(library, 0x034129FB, name, 4, 0, 0, result), 0);
            const type = source.memory.lwu(result);
            assert.equal(source.call(library, 0x0A34C078, type, name, 0, result), 0);
            const object = source.memory.lwu(result), uid = source.memory.lwu(object + 12);
            source.memory.sw(object + 28, 0x23456789);

            const modules = original.manager.initializedModules;
            modules.forEach(module => restored.manager.getByName(module));
            original.context.threadManager.clock.leaveIdle();
            restored.context.threadManager.clock.leaveIdle();
            const bytes = encodeState(original.context, original.bindings, 'kernel-uids', 0, false, undefined, modules);
            decodeState(bytes, restored.bindings, 'kernel-uids').restore();

            const resumed = syscallFixture(false, restored.context);
            assert.equal(resumed.call(library, 0x44BDF332, uid, type, result), 0);
            assert.equal(resumed.memory.lwu(result), object);
            assert.equal(resumed.memory.lwu(object + 28), 0x23456789);
            assert.equal(resumed.memory.lwu(type + 4), object);
            assert.equal(resumed.call(library, 0x361F0F88, uid), 0);
            assert.equal(resumed.memory.lwu(type + 4), type);
        } finally {
            original.emulator.stop();
            restored.emulator.stop();
        }
    });

    it('rebinds the initialized HLE modules to a fresh runtime', () => {
        const original = freshHleRuntime();
        const restored = freshHleRuntime();
        try {
            const providers = Object.entries(original.manager['names']);
            for (const [name, classes] of providers) {
                if (classes.some(type => type.prototype?.natives?.length)) original.manager.getByName(name);
            }
            const modules = original.manager.initializedModules;
            assert.ok(modules.includes('sceMpeg') && modules.includes('scePsmfPlayer') && modules.includes('sceLibFont'));
            original.context.threadManager.clock.leaveIdle();
            const bytes = encodeState(original.context, original.bindings, 'hle', 0, false, undefined, modules);
            const wrappers = modules.map(name => restored.manager.getByName(name));
            restored.context.threadManager.clock.leaveIdle();
            decodeState(bytes, restored.bindings, 'hle').restore();
            for (const [index, name] of modules.entries()) assert.ok(restored.manager.getByName(name) === wrappers[index]);
        } finally {
            original.emulator.stop();
            restored.emulator.stop();
        }
    });

    for (const pooled of [false, true]) {
        const backing = pooled ? 'with a shared network pool' : 'without a shared network pool';
        it(`restores offline ad hoc listeners, pending datagrams and cancellation in a fresh launch ${backing}`, () => {
            const original = freshHleRuntime();
            const restored = freshHleRuntime();
            try {
                const adhoc = original.manager.getByName('sceNetAdhoc').getInstance(sceNetAdhoc)!;
                const net = original.context.netManager;
                const stats = 0x08930000;
                if (pooled) {
                    const thread = original.context.threadManager.create('Network pool owner', 0, 0x20, 0x2000);
                    const guest = syscallFixture(false, original.context, thread.state);
                    assert.equal(guest.call('sceNet', 0x39AF39A6, 0x1000, 32, 0x1000, 32, 0x1000), 0);
                }
                assert.equal(adhoc.sceNetAdhocInit(), 0);
                net.adhocGroup = 'LOCAL';
                const id = adhoc.sceNetAdhocPdpCreate(Stream.fromUint8Array(net.mac), 1234, 64, 0);
                assert.ok(id > 0);
                const packet = {type: 'sceNetAdhocPdpSend', port: 1234, mac: net.mac, payload: new Uint8Array([42])};
                net.onmessage(1234).dispatch(packet);
                original.context.threadManager.clock.leaveIdle();
                const bytes = encodeState(original.context, original.bindings, 'adhoc', 0, false);
                const module = restored.manager.getByName('sceNetAdhoc').getInstance(sceNetAdhoc)!;
                if (pooled) restored.manager.getByName('sceNet');
                restored.context.threadManager.clock.leaveIdle();
                decodeState(bytes, restored.bindings, 'adhoc').restore();

                const network = restored.context.netManager;
                assert.equal(network.onPacket.length, 1);
                assert.equal(network.onAdhocPeersChanged.length, 1);
                network.onAdhocPeersChanged.dispatch([]);
                network.onmessage(1234).dispatch({...packet, payload: new Uint8Array([77])});
                const thread = restored.context.threadManager.create('receive', 0x08810000, 0x20);
                const guest = syscallFixture(false, restored.context, thread.state);
                const expectPoolFree = (free: number) => {
                    if (!pooled) return;
                    assert.equal(guest.call('sceNet', 0xCC393E48, stats), 0);
                    assert.equal(guest.memory.lwu(stats + 8), free);
                };
                expectPoolFree(0x1000 - 0x20 - 16);
                for (const expected of [42, 77]) {
                    const data = Stream.fromSize(1);
                    const size = Stream.fromSize(4);
                    size.slice().writeInt32(data.available);
                    assert.equal(module.sceNetAdhocPdpRecv(id, null, null, data.slice(), size, 0, 1, thread), 0);
                    assert.equal(data.readUInt8(), expected);
                }
                expectPoolFree(0x1000 - 0x20);
                assert.equal(module.sceNetAdhocTerm(), 0);
                assert.equal(network.onmessage(1234).length, 0);
                assert.equal(network.onPacket.length, 0);
                assert.equal(network.onAdhocPeersChanged.length, 0);
                assert.equal(net.onPacket.length, 1);
            } finally {
                original.emulator.stop();
                restored.emulator.stop();
            }
        });
    }

    it('restores a network channel timeout and an abort waiting for the network lock', async () => {
        const emulator = new Emulator(createMemory());
        emulator.persistSaveStates = true;
        emulator.start();
        emulator.setPaused(true);
        const {context} = emulator;
        const {threadManager} = context;
        const create = (name: string, priority: number) => {
            const thread = threadManager.create(name, CpuSpecialAddresses.EXIT_THREAD, priority, 0x2000);
            return thread.id = threadManager.threadUids.allocate(thread);
        };
        const owner = create('Network lock holder', 0x20);
        const waiter = create('Waiting for network lock', 0x30);
        const sleeper = create('Waiting on network channel', 0x40);
        const thread = (id: number) => threadManager.threadUids.get(id)!;
        const fixture = (id: number) => syscallFixture(false, context, thread(id).state);
        const lib = 'sceNet_lib', key = 0x08931000;
        try {
            context.symbolLookup = {getSymbolAt: () => null};
            await emulator['preparePersistedState'](Uint8Array.of(0x53, 0x50, 0x4c).buffer);
            let ownerCall = fixture(owner).call;
            const waitCall = fixture(waiter).call;
            assert.equal(ownerCall('sceNet', 0x39AF39A6, 0x4000, 0x28, 0x1800, 0x30, 0x1000), 0);
            const threadInfo = waitCall(lib, 0xCA3CF5EB);
            assert.ok(context.memory.isValidRange(threadInfo, 100));
            const threadInfoSemaphore = context.memory.lwu(threadInfo + 76);
            assert.equal(waitCall(lib, 0xD861EF33, 75), 0);
            assert.equal(waitCall(lib, 0x94B44F26), 1);
            waitCall(lib, 0xF6DB0A0B, key, 0);
            assert.equal(ownerCall(lib, 0x94B44F26), 1);
            assert.equal(ownerCall(lib, 0x7574FDA1, key), 0);
            assert.equal(ownerCall('sceNet', 0xAD6844C6, waiter), 0);
            const sleeperCall = fixture(sleeper).call;
            const timedRecord = sleeperCall(lib, 0xCA3CF5EB);
            sleeperCall(lib, 0xF6DB0A0B, key + 4, 20000);
            const timedSemaphore = context.memory.lwu(timedRecord + 76);
            const alarm = context.memory.lwu(timedRecord + 68);
            const spl = thread(waiter).waitId;
            assert.ok(spl && timedSemaphore && alarm);
            assert.equal(thread(sleeper).waitId, timedSemaphore);

            await emulator.saveState(3);
            assert.equal(ownerCall(lib, 0x515B2F33, 1), 0);
            assert.equal(thread(waiter).state.V0, 4);
            assert.equal(waitCall(lib, 0x757085B0, threadInfo, 0), 0);
            assert.equal(ownerCall('sceNet', 0x50647530, waiter), 0);
            assert.equal(ownerCall(lib, 0x7574FDA1, key + 4), 0);
            assert.equal(thread(sleeper).state.V0, 0);
            await emulator.loadState(3);

            ownerCall = fixture(owner).call;
            const restored = fixture(waiter).call;
            assert.equal(thread(waiter).waitId, spl);
            assert.ok(thread(sleeper).waitingPromise);
            assert.equal(thread(sleeper).waitId, timedSemaphore);
            assert.equal(context.memory.lwu(timedRecord + 68), alarm);
            assert.equal(ownerCall(lib, 0x515B2F33, 1), 0);
            assert.equal(thread(waiter).state.V0, 4);
            assert.equal(restored(lib, 0xBB2B3DDB, waiter), threadInfo);
            assert.equal(context.memory.lwu(threadInfo + 76), threadInfoSemaphore);
            assert.equal(restored(lib, 0x435843CB), 75);
            assert.equal(restored(lib, 0x94B44F26), 0);
            assert.equal(restored(lib, 0x515B2F33, 1), 0);
            assert.equal(restored(lib, 0x757085B0, threadInfo, 0), 0);
            assert.equal(ownerCall('sceNet', 0x50647530, waiter), 0);
            emulator.setPaused(false);
            threadManager.clock.advanceMicroseconds(21000);
            while (threadManager.clock.runDue()) {}
            assert.equal(thread(sleeper).waitingPromise, null);
            assert.equal(thread(sleeper).state.V0, 11);
        } finally {
            emulator.stop();
        }
    });

    it('restores an Ethernet link change, queued notice and network random stream through a persistent save slot', async () => {
        const emulator = new Emulator(createMemory());
        emulator.persistSaveStates = true;
        emulator.start();
        emulator.setPaused(true);
        const {context, memory} = emulator;
        const {threadManager} = context;
        const caller = threadManager.create('Network save caller', CpuSpecialAddresses.EXIT_THREAD, 0x20, 0x2000);
        const callerId = caller.id = threadManager.threadUids.allocate(caller);
        const linkCaller = threadManager.create('Ethernet link save caller', CpuSpecialAddresses.EXIT_INTERRUPT, 0x21, 0x2000);
        const linkCallerId = linkCaller.id = threadManager.threadUids.allocate(linkCaller);
        const driver = 'sceNetIfhandle_driver', lib = 'sceNet_lib', kernel = 'ThreadManForUser';
        const handle = 0x08931000, mac = handle + 0x40, name = mac + 8, notice = name + 0x20;
        try {
            context.symbolLookup = {getSymbolAt: () => null};
            await emulator['preparePersistedState'](Uint8Array.of(0x49, 0x46, 0x4e, 0x44).buffer);
            memory.writeUint8Array(mac, Uint8Array.of(2, 1, 2, 3, 4, 5));
            memory.getPointerStream(name)!.writeStringz('eth');
            const call = syscallFixture(false, context, caller.state).call;
            assert.equal(call('sceNet', 0x39AF39A6, 0x4000, 0x28, 0x1800, 0x30, 0x1000), 0);
            assert.equal(call(driver, 0x16042084, handle), 0);
            call(driver, 0xAE81C0CB, handle, mac, name);
            const worker = threadManager.threads.elements.find(thread => thread.name === 'SceNetNetintr')!;
            const workerId = worker.id;
            const runWorker = () => {
                const activeWorker = threadManager.threadUids.get(workerId)!;
                for (let i = 0; i < 32 && activeWorker.running; i++) {
                    try { activeWorker.runStep(); }
                    catch (error) { if (!CpuBreakException.is(error)) throw error; }
                }
                assert.ok(activeWorker.waitingPromise);
            };
            runWorker();
            const record = memory.lwu(handle);
            assert.equal(call(lib, 0xD60225A3, mac), record);
            const event = call(kernel, 0x55C20A00, name, 0, 0);
            assert.equal(call(lib, 0xAB7DD9A5, name, event, 0x20), 0);
            call(driver, 0x263767F6, handle, 0x51, 0x10203040);
            for (let i = 0; i < 519; i++) call(lib, 0x1858883D);
            const activate = handle + 0x100;
            new MipsAssembler().assembleToMemory(memory, activate, ['jr r31', 'nop']);
            memory.sw(handle + 8, activate);
            const linkCall = syscallFixture(false, context, linkCaller.state).call;
            linkCall(lib, 0x5216CBF5, name);
            for (let i = 0; i < 16 && linkCaller.inCallback; i++) {
                try { linkCaller.runStep(); }
                catch (error) { if (!CpuBreakException.is(error)) throw error; }
            }
            const completion = memory.lwu(record + 0x100);
            assert.equal(linkCaller.waitId, completion);
            assert.equal(memory.lwu(record + 0x108), 1);
            await emulator.saveState(3);
            const next = [call(lib, 0x1858883D), call(lib, 0x1858883D), call(lib, 0x1858883D)];
            call(driver, 0xF94BAF52, handle, 0, 17);
            assert.equal(linkCaller.state.V0, 17);
            assert.equal(call(lib, 0xD1BE2CE9, name, notice, notice + 4), 0);
            assert.equal(call(lib, 0xD1BE2CE9, name, notice, notice + 4), SceKernelErrors.ERROR_NET_NO_EVENT);
            call(driver, 0x54D1AEA1, handle);
            runWorker();
            assert.equal(call(lib, 0xD60225A3, mac), 0);

            await emulator.loadState(3);
            const restored = syscallFixture(false, context, threadManager.threadUids.get(callerId)!.state).call;
            assert.equal(restored(lib, 0xD60225A3, mac), record);
            const restoredLink = threadManager.threadUids.get(linkCallerId)!;
            assert.equal(restoredLink.waitId, completion);
            assert.equal(memory.lhu(record + 48), 0x8863);
            restored(driver, 0xF94BAF52, handle, 0, 23);
            assert.equal(restoredLink.state.V0, 23);
            assert.equal(memory.lwu(record + 0x108), 0);
            assert.equal(restored(lib, 0x80E1933E, name, notice, notice + 4), 0);
            assert.equal(memory.lwu(notice), event);
            assert.equal(memory.lwu(notice + 4), 0x20);
            assert.equal(restored(lib, 0xD1BE2CE9, name, notice, notice + 4), 0);
            assert.equal(memory.lwu(notice), 0x51);
            assert.equal(memory.lwu(notice + 4), 0x10203040);
            assert.equal(restored(lib, 0xD1BE2CE9, name, notice, notice + 4), SceKernelErrors.ERROR_NET_NO_EVENT);
            assert.equal(next.join(), [restored(lib, 0x1858883D), restored('sceNet', 0x1858883D), restored(lib, 0x1858883D)].join());
            memory.sw(handle + 12, activate);
            memory.sh(name + 16, 0x8822);
            const restoredLinkCall = syscallFixture(false, context, restoredLink.state).call;
            restoredLinkCall(lib, 0x13A8B98A, 0, 0x80206910, name, 0);
            for (let i = 0; i < 16 && (restoredLink.kernelEntry || restoredLink.inCallback); i++) {
                try { restoredLink.runStep(); }
                catch (error) { if (!CpuBreakException.is(error)) throw error; }
            }
            assert.equal(restoredLink.waitingPromise, null);
            assert.equal(restored(lib, 0xEA42B353, name, notice), SceKernelErrors.ERROR_NET_INTERFACE_BUSY);
            await emulator.saveState(4);
            restored(driver, 0xF94BAF52, handle, 0, 29);
            assert.equal(restored(lib, 0xEA42B353, name, notice), 0);
            assert.equal(memory.lw(notice), 29);

            await emulator.loadState(4);
            const resumed = syscallFixture(false, context, threadManager.threadUids.get(callerId)!.state).call;
            assert.equal(resumed(lib, 0x13A8B98A, 0, 0xC0206911, name, 0), SceKernelErrors.ERROR_NET_INTERFACE_BUSY);
            assert.equal(resumed(lib, 0xEA42B353, name, notice), SceKernelErrors.ERROR_NET_INTERFACE_BUSY);
            resumed(driver, 0xF94BAF52, handle, 0, -31);
            assert.equal(resumed(lib, 0xEA42B353, name, notice), 0);
            assert.equal(memory.lw(notice), -31);
            assert.equal(resumed('sceNet', 0x281928A9), 0);
            assert.equal(resumed(lib, 0xD60225A3, mac), 0);
        } finally {
            emulator.stop();
        }
    });

    it('resumes a blocked Ethernet receive-context callback from a persistent save slot', async () => {
        const emulator = new Emulator(createMemory());
        emulator.persistSaveStates = true;
        emulator.start();
        emulator.setPaused(true);
        const {context, memory} = emulator;
        const {threadManager, moduleManager} = context;
        const caller = threadManager.create('Network callback save caller', CpuSpecialAddresses.EXIT_THREAD, 0x20, 0x2000);
        const callerId = caller.id = threadManager.threadUids.allocate(caller);
        const driver = 'sceNetIfhandle_driver', lib = 'sceNet_lib', kernel = 'ThreadManForUser';
        const handle = 0x08931000, mac = handle + 0x40, name = mac + 8, queue = handle + 0x60;
        const select = handle + 0x100, filter = select + 0x80, wait = filter + 0x20;
        const step = (thread: typeof caller) => {
            try { thread.runStep(); }
            catch (error) { if (!CpuBreakException.is(error)) throw error; }
        };
        try {
            context.symbolLookup = {getSymbolAt: () => null};
            await emulator['preparePersistedState'](Uint8Array.of(0x52, 0x58, 0x43, 0x54).buffer);
            memory.writeUint8Array(mac, Uint8Array.of(2, 1, 2, 3, 4, 5));
            memory.getPointerStream(name)!.writeStringz('eth');
            memory.sw(queue + 12, 1);
            const call = syscallFixture(false, context, caller.state).call;
            const gate = call(kernel, 0xD6DA4BA1, name, 0, 0, 1);
            const waitExport = moduleManager.getByName(kernel).getByNid(0x4E3A1105);
            const waitSyscall = caller.state.syscallManager.register(waitExport);
            const assembler = new MipsAssembler();
            assembler.assembleToMemory(memory, wait, ['jr r31', `syscall ${waitSyscall}`]);
            assembler.assembleToMemory(memory, filter, ['jr r31', 'li r2,0']);
            assembler.assembleToMemory(memory, select, [
                'addiu r29,r29,-16', 'sw r31,12(r29)',
                `lui r8,${queue >>> 16}`, `ori r8,r8,${queue & 0xFFFF}`, 'sw r8,0(r6)',
                `li r4,${gate}`, 'li r5,1', 'li r6,0', `jal ${wait}`, 'nop',
                'lw r31,12(r29)', 'jr r31', 'addiu r29,r29,16',
            ]);
            assert.equal(call('sceNet', 0x39AF39A6, 0x4000, 0x28, 0x1800, 0x30, 0x1000), 0);
            assert.equal(call(lib, 0x1F94AFD9, select), 0);
            assert.equal(call(driver, 0x16042084, handle), 0);
            call(driver, 0xAE81C0CB, handle, mac, name);
            const worker = threadManager.threads.elements.find(thread => thread.name === 'SceNetNetintr')!;
            const workerId = worker.id;
            const runWorker = () => {
                const activeWorker = threadManager.threadUids.get(workerId)!;
                for (let i = 0; i < 32 && activeWorker.running; i++) step(activeWorker);
                assert.ok(activeWorker.waitingPromise);
                return activeWorker;
            };
            runWorker();
            memory.sh(memory.lwu(handle) + 48, 1);
            assert.equal(call(driver, 0x0542835F, filter, 0, 0), 0);
            const packet = call(driver, 0x4CF15C43, 0, 1);
            const data = memory.lwu(packet + 8);
            memory.memset(data, 0, 48);
            memory.writeUint8Array(data, memory.readBytes(mac, 6));
            memory.writeUint8Array(data + 12, Uint8Array.of(0x88, 0xC8, 0, 2));
            memory.sw(packet + 12, 48);
            memory.sw(packet + 24, 48);
            call(driver, 0xC28F6FF2, handle, packet);
            for (let i = 0; i < 16 && caller.inCallback; i++) step(caller);
            assert.ok(runWorker().inCallback);
            assert.equal(worker.waitId, gate);
            assert.equal(memory.lwu(queue + 8), 0);
            await emulator.saveState(3);

            assert.equal(call(kernel, 0x3F53E640, gate, 1), 0);
            assert.ok(!runWorker().inCallback);
            assert.equal(memory.lwu(queue), packet);
            assert.equal(memory.lwu(queue + 8), 1);
            await emulator.loadState(3);
            assert.equal(memory.lwu(queue + 8), 0);
            const restored = syscallFixture(false, context, threadManager.threadUids.get(callerId)!.state).call;
            assert.equal(threadManager.threadUids.get(workerId)!.waitId, gate);
            assert.equal(restored(kernel, 0x3F53E640, gate, 1), 0);
            assert.ok(!runWorker().inCallback);
            assert.equal(memory.lwu(queue), packet);
            assert.equal(memory.lwu(queue + 8), 1);
            assert.equal(restored(driver, 0xF56FAC82, packet), 0);
            assert.equal(restored('sceNet', 0x281928A9), 0);
        } finally {
            emulator.stop();
        }
    });

    it('restores a queued network receive callback through a persistent save slot', async () => {
        const emulator = new Emulator(createMemory());
        emulator.persistSaveStates = true;
        emulator.start();
        emulator.setPaused(true);
        const {context, memory} = emulator;
        const {threadManager} = context;
        const caller = threadManager.create('Network callback caller', CpuSpecialAddresses.EXIT_THREAD, 0x20, 0x2000);
        const callerId = caller.id = threadManager.threadUids.allocate(caller);
        const lib = 'sceNet_lib', result = 0x08931000, handler = result + 0x100;
        try {
            context.symbolLookup = {getSymbolAt: () => null};
            await emulator['preparePersistedState'](Uint8Array.of(0x4e, 0x49, 0x4e, 0x54).buffer);
            new MipsAssembler().assembleToMemory(memory, handler, [
                `lui r8,${result >>> 16}`, `ori r8,r8,${result & 0xFFFF}`,
                'lw r9,0(r8)', 'addiu r9,r9,1', 'sw r9,0(r8)', 'jr r31', 'nop',
            ]);
            const call = syscallFixture(false, context, caller.state).call;
            assert.equal(call('sceNet', 0x39AF39A6, 0x4000, 0x28, 0x1800, 0x30, 0x1000), 0);
            assert.equal(call(lib, 0xB3A48B7F, handler, 0), 0);
            const worker = threadManager.threads.elements.find(thread => thread.name === 'SceNetNetintr')!;
            const workerId = worker.id;
            const runWorker = () => {
                const activeWorker = threadManager.threadUids.get(workerId)!;
                for (let i = 0; i < 32 && activeWorker.running; i++) {
                    try { activeWorker.runStep(); }
                    catch (error) { if (!CpuBreakException.is(error)) throw error; }
                }
                assert.ok(activeWorker.waitingPromise);
            };
            runWorker();
            assert.equal(call(lib, 0x05D525E4, 29), 0);
            assert.equal(call(lib, 0x05D525E4, 29), 0);
            await emulator.saveState(3);
            assert.equal(call(lib, 0x949F1FBB), 0);
            runWorker();
            assert.equal(memory.lwu(result), 0);

            await emulator.loadState(3);
            runWorker();
            assert.equal(memory.lwu(result), 1);
            const restored = syscallFixture(false, context, threadManager.threadUids.get(callerId)!.state).call;
            assert.equal(restored('sceNet', 0x281928A9), 0);
            assert.ok(!threadManager.threadUids.has(workerId));
        } finally {
            emulator.stop();
        }
    });

    for (const backend of ['interpreter', 'javascript', 'wasm'] as const) {
        it(`restores blocking PDP and PTP socket calls through a persistent save slot with ${backend}`, async () => {
            const emulator = new Emulator(createMemory());
            emulator.cpuConfig.backend = backend;
            emulator.persistSaveStates = true;
            emulator.start();
            emulator.setPaused(true);
            const {context, memory} = emulator;
            const {netManager, threadManager} = context;
            const makeThread = (name: string) => {
                const thread = threadManager.create(name, CpuSpecialAddresses.EXIT_THREAD, 0x20, 0x2000);
                return thread.id = threadManager.threadUids.allocate(thread);
            };
            const sender = makeThread('PDP sender');
            const receiver = makeThread('PDP receiver');
            const poller = makeThread('PDP poller');
            const getThread = (id: number) => threadManager.threadUids.get(id)!;
            const guest = (id: number) => {
                const stub = syscallFixture(backend === 'interpreter', context, getThread(id).state);
                return (nid: number, ...args: number[]) => stub.call('sceNetAdhoc', nid, ...args);
            };
            const mac = 0x08931000, from = mac + 8, port = from + 8, length = port + 4;
            const input = length + 4, output = input + 8, descriptor = output + 8;
            const payload = Uint8Array.of(42, 7, 123);
            try {
                context.symbolLookup = {getSymbolAt: () => null};
                await emulator['preparePersistedState'](Uint8Array.of(0x50, 0x44, 0x50).buffer);
                netManager.adhocGroup = 'LOCAL';
                memory.writeUint8Array(mac, netManager.mac);
                memory.writeUint8Array(input, payload);
                let call = guest(sender);
                assert.equal(call(0xE1D621D7), 0);
                const source = call(0x6F92741B, mac, 1234, 64, 0);
                const target = call(0x6F92741B, mac, 5678, 64, 0);
                assert.ok(source > 0 && target > 0 && source !== target);
                memory.sw(length, payload.length);
                memory.sw(descriptor, target);
                memory.sw(descriptor + 4, 2);
                guest(poller)(0x7A662D6B, descriptor, 1, 2000, 0);
                guest(receiver)(0xDFE53E03, target, from, port, output, length, 0, 0);
                assert.ok(getThread(poller).waitingPromise && getThread(receiver).waitingPromise);

                await emulator.saveState(3);
                assert.equal(call(0x7F27BB5E, target, 0), 0);
                assert.equal(getThread(receiver).state.V0 >>> 0, SceKernelErrors.ERROR_NET_ADHOC_SOCKET_DELETED);
                assert.equal(getThread(poller).state.V0 >>> 0, SceKernelErrors.ERROR_NET_ADHOC_INVALID_SOCKET_ID);
                await emulator.loadState(3);
                assert.ok(getThread(poller).waitingPromise && getThread(receiver).waitingPromise);
                call = guest(sender);
                assert.equal(call(0xABED3790, source, mac, 5678, input, payload.length, 0, 1), 0);
                assert.equal(getThread(receiver).state.V0, 0);
                assert.equal(getThread(poller).state.V0, 1);
                assert.ok(!getThread(poller).waitingPromise && !getThread(receiver).waitingPromise);
                assert.equal(memory.lwu(descriptor + 8), 2);
                assert.equal(memory.lwu(length), payload.length);
                assert.equal(memory.lhu(port), 1234);
                assert.equal(memory.readBytes(from, 6).join(), netManager.mac.join());
                assert.equal(memory.readBytes(output, payload.length).join(), payload.join());

                await emulator.loadState(3);
                const {clock} = threadManager;
                emulator.setPaused(false);
                clock.leaveIdle();
                clock.advanceMicroseconds(2099);
                while (clock.runDue()) {}
                assert.ok(getThread(poller).waitingPromise);
                clock.advanceMicroseconds(2);
                while (clock.runDue()) {}
                emulator.setPaused(true);
                assert.equal(getThread(poller).state.V0 >>> 0, SceKernelErrors.ERROR_NET_ADHOC_TIMEOUT);
                assert.ok(!getThread(poller).waitingPromise && getThread(receiver).waitingPromise);

                call = guest(sender);
                assert.equal(call(0x7F27BB5E, target, 0), 0);
                const listener = call(0xE08BDAC1, mac, 5678, 2, 1000, 3, 1, 0);
                assert.ok(listener > 0 && listener < 256);
                guest(receiver)(0x9DF81198, listener, from, port, 0, 0);
                assert.ok(getThread(receiver).waitingPromise);
                await emulator.saveState(4);
                await emulator.loadState(4);
                assert.ok(getThread(receiver).waitingPromise);
                call = guest(sender);
                const client = call(0x877F6D66, mac, 1234, mac, 5678, 2, 1000, 3, 0);
                assert.ok(client > 0 && client < 256);
                const accepted = getThread(receiver).state.V0;
                assert.ok(!getThread(receiver).waitingPromise && accepted > 0 && accepted < 256 && accepted !== client);
                assert.equal(memory.lhu(port), 1234);

                memory.sw(length, payload.length);
                call(0x4DA4C788, client, input, length, 0, 0);
                assert.ok(getThread(sender).waitingPromise);
                assert.equal(memory.lwu(length), 2);
                await emulator.saveState(5);

                const receivePtp = () => {
                    memory.sw(descriptor, payload.length);
                    return guest(receiver)(0x8BEA2B3E, accepted, output, descriptor, 0, 0);
                };
                const drainPtp = () => {
                    assert.equal(receivePtp(), 0);
                    assert.equal(memory.lwu(descriptor), 2);
                    assert.equal(memory.readBytes(output, 2).join(), payload.subarray(0, 2).join());
                    assert.ok(!getThread(sender).waitingPromise);
                    assert.equal(getThread(sender).state.V0, 0);
                    assert.equal(memory.lwu(length), payload.length);
                    assert.equal(receivePtp(), 0);
                    assert.equal(memory.lwu(descriptor), 1);
                    assert.equal(memory.lbu(output), payload[2]);
                };
                drainPtp();
                await emulator.loadState(5);
                assert.ok(getThread(sender).waitingPromise);
                assert.equal(memory.lwu(length), 2);
                drainPtp();

                receivePtp();
                assert.ok(getThread(receiver).waitingPromise);
                await emulator.saveState(4);
                await emulator.loadState(4);
                assert.ok(getThread(receiver).waitingPromise);
                memory.sw(length, 1);
                assert.equal(guest(sender)(0x4DA4C788, client, input, length, 0, 1), 0);
                assert.ok(!getThread(receiver).waitingPromise);
                assert.equal(getThread(receiver).state.V0, 0);
                assert.equal(memory.lwu(descriptor), 1);
                assert.equal(memory.lbu(output), payload[0]);

                const absentPeer = mac + 0x80;
                const otherMac = netManager.mac.slice();
                otherMac[5] ^= 0x01;
                memory.writeUint8Array(absentPeer, otherMac);
                call = guest(sender);
                const connecting = call(0x877F6D66, mac, 2345, absentPeer, 5678, 2, 1000, 1, 0);
                assert.ok(connecting > 0 && connecting < 256);
                call(0xFC6FC07B, connecting, 0, 0);
                assert.ok(getThread(sender).waitingPromise);
                const advance = (micros: number) => {
                    emulator.setPaused(false);
                    clock.leaveIdle();
                    clock.advanceMicroseconds(micros);
                    while (clock.runDue()) {}
                    emulator.setPaused(true);
                };
                advance(2400);
                assert.ok(getThread(sender).waitingPromise);
                await emulator.saveState(4);
                await emulator.loadState(4);
                assert.ok(getThread(sender).waitingPromise);
                advance(1000);
                assert.ok(getThread(sender).waitingPromise);
                advance(1000);
                assert.ok(!getThread(sender).waitingPromise);
                assert.equal(getThread(sender).state.V0 >>> 0, SceKernelErrors.ERROR_NET_ADHOC_CONNECTION_REFUSED);
            } finally {
                emulator.stop();
            }
        });
    }

    it('restores a shared HLE stub after its NID gains a dedicated handler', () => {
        function runtime(split: boolean) {
            const handler = (nid: number, name: string) => () => Object.assign(new NativeFunction(), {
                name, nid, nativeCall: () => name, call: () => {},
            });
            const natives = [
                handler(0xf3f76017, split ? 'oskStatus' : 'inactive'),
                handler(0x6332aa39, 'inactive'),
            ];
            if (split) natives.push(handler(0x4b85c861, 'oskUpdate'));
            const module = new ModuleWrapper('sceUtility', [{natives}]);
            const root = {module, imported: module.getByNid(0xf3f76017)};
            return {root, bindings: new StateBindings(root, {})};
        }

        const old = runtime(false);
        const bytes = encodeState(old.root, old.bindings, 'hle', 0, false);
        const next = runtime(true);
        const {module} = next.root;
        const status = module.getByName('oskStatus');
        decodeState(bytes, next.bindings, 'hle').restore();
        assert.ok(next.root.imported === status && module.getByNid(0xf3f76017) === status);
        assert.equal(next.root.imported.nativeCall(), 'oskStatus');
        assert.equal(status.name, 'oskStatus');
        assert.ok(module.getByName('oskStatus') === status);
        assert.equal(module.getByName('inactive').nid, 0x6332aa39);
        assert.equal(module.getByNid(0x4b85c861).name, 'oskUpdate');
    });

    it('rejects a missing HLE export even when another NID has its old name', () => {
        function runtime(nid: number) {
            const natives = [() => Object.assign(new NativeFunction(), {
                name: 'inactive', nid, nativeCall: () => nid, call: () => {},
            })];
            const module = new ModuleWrapper('sceUtility', [{natives}]);
            return {module, bindings: new StateBindings(module, {})};
        }
        const old = runtime(0xf3f76017);
        const bytes = encodeState(old.module, old.bindings, 'hle', 0, false);
        const next = runtime(0x6332aa39);
        let failed = false;
        try { decodeState(bytes, next.bindings, 'hle'); }
        catch { failed = true; }
        assert.ok(failed);
        assert.equal(next.module.getByName('inactive').nativeCall(), 0x6332aa39);
    });

    it('resumes library creation while a font allocation callback is active', async () => {
        const original = freshHleRuntime();
        const restored = freshHleRuntime();
        try {
            const {context, manager} = original;
            const {memory, threadManager} = context;
            const font = manager.getByName('sceLibFont').getInstance(sceLibFont)!;
            const thread = threadManager.create('font allocation', 0x08810000, 0x20);
            thread.id = threadManager.threadUids.allocate(thread);
            const input = 0x08820000, error = input + 0x100, allocator = 0x08810100, free = 0x08810200;
            const params = memory.getPointerStream(input, 0x2c)!;
            params.writeUInt32(123).writeUInt32(2).writeUInt32(0).writeUInt32(allocator).writeUInt32(free);
            const output = memory.getPointerStream(error, 4)!;
            const interrupted = await assert.catchExceptionAsync(() => font.sceFontNewLib(params.sliceFrom(0), output, thread));
            assert.ok(CpuBreakException.is(interrupted));
            const library = 0x08821000;
            thread.returnFromCallback(library);
            assert.equal(thread.state.PC, allocator);
            assert.equal(thread.state.getGPR(5), 2 * 0x4c);

            threadManager.clock.leaveIdle();
            const state = encodeState(context, original.bindings, 'font', 0, false);
            const restoredFont = restored.manager.getByName('sceLibFont').getInstance(sceLibFont)!;
            restored.context.threadManager.clock.leaveIdle();
            decodeState(state, restored.bindings, 'font').restore();

            const resumed = restored.context.threadManager.threadUids.get(thread.id)!;
            assert.equal(resumed.state.PC, allocator);
            assert.equal(resumed.state.getGPR(5), 2 * 0x4c);
            resumed.returnFromCallback(0x08822000);
            resumed.returnFromCallback(0x08823000);
            resumed.returnFromCallback(0x08824000);
            assert.equal(restoredFont.sceFontGetNumFontList(library, restored.context.memory.getPointerStream(error, 4)), 18);
            assert.equal(restored.context.memory.readUInt32(error), 0);
            assert.equal(restored.context.memory.readUInt32(library), 123);
        } finally {
            original.emulator.stop();
            restored.emulator.stop();
        }
    });

    it('saves and restores while a runnable thread keeps scheduling the next CPU slice', async () => {
        const emulator = new Emulator(createMemory());
        emulator.start();
        try {
            emulator.context.symbolLookup = {getSymbolAt: () => null};
            const entry = 0x08001000;
            emulator.memory.sw(entry | 0x40000000, 0x1000ffff); // b .
            emulator.memory.sw((entry + 4) | 0x40000000, 0x24420001); // addiu v0, v0, 1
            const thread = emulator.context.threadManager.create('busy loop', entry, 10);
            thread.start();
            // A GE completion can post a host callback after the snapshot
            // barrier drains the previous slice. Only the guest is restored.
            emulator.prepareDisplaySave = async () => {
                emulator.context.threadManager.eventOcurred();
                return true;
            };
            await emulator.saveState();
            const count = thread.preemptionCount;
            assert.ok(count > 0);
            await waitAsync(16);
            assert.ok(thread.preemptionCount > count);
            await emulator.loadState();
            assert.equal(thread.preemptionCount, count);
            await waitAsync(16);
            assert.ok(thread.preemptionCount > count);
        } finally {
            emulator.stop();
        }
    });

    it('lets guest timers complete media work while waiting for the renderer', async () => {
        const emulator = new Emulator();
        emulator.start();
        let saving: Promise<void> | undefined;
        let completeHostWork: (() => void) | undefined;
        try {
            emulator.context.symbolLookup = {getSymbolAt: () => null};
            emulator.gpu['wv'].value = false;
            let completed = false;
            const manager = emulator.context.threadManager;
            PromiseFast.fromPromise(new Promise<void>(resolve => {
                completeHostWork = resolve;
                manager.clock.schedule(50000, () => {
                    completed = true;
                    emulator.gpu.sync();
                    resolve();
                });
            }));
            manager.eventOcurred();
            saving = emulator.saveState();
            await Promise.race([saving, waitAsync(1000)]);
            assert.ok(completed && emulator.hasSavedState);
        } finally {
            completeHostWork?.();
            emulator.stop();
            await saving?.catch(() => undefined);
        }
    });

    it('retries a busy snapshot on the worker sync boundary before the next list starts', async () => {
        const emulator = new Emulator(createMemory());
        emulator.start();
        try {
            emulator.context.symbolLookup = {getSymbolAt: () => null};
            const entry = 0x08001000;
            emulator.memory.sw(entry | 0x40000000, 0x1000ffff); // b .
            const thread = emulator.context.threadManager.create('next draw', entry, 10);
            let attempts = 0, syncs = 0;
            emulator.context.setGeBackend(Object.assign(Object.create(emulator.gpu), {
                async waitForSnapshotSync() {
                    syncs++;
                    await waitAsync(1);
                    thread.start();
                },
            }));
            emulator.prepareDisplaySave = async () => {
                if (++attempts === 1) return false;
                assert.equal(syncs, 1);
                assert.equal(thread.preemptionCount, 0);
                return true;
            };
            await emulator.saveState();
            assert.equal(attempts, 2);
            await waitAsync(16);
            assert.ok(thread.preemptionCount > 0);
        } finally {
            emulator.context.setGeBackend();
            emulator.stop();
        }
    });

    it('retries a busy worker display snapshot and restores display state after guest memory', async () => {
        const emulator = new Emulator(createMemory());
        emulator.start();
        try {
            emulator.context.symbolLookup = {getSymbolAt: () => null};
            const address = 0x08001000;
            emulator.memory.sb(address, 31);
            emulator.display.address = 0x04088000;
            const frame = {
                transfer: null, normal: new Float32Array(3), texcoord: new Float32Array(2),
                transferNormal: new Float32Array(3), transferTexcoord: new Float32Array(2),
            };
            let attempts = 0;
            emulator.prepareDisplaySave = async () => {
                await waitAsync(0);
                return ++attempts > 1;
            };
            emulator.captureDisplayFrame = () => {
                assert.equal(attempts, 2);
                return frame;
            };
            await emulator.saveState();
            assert.equal(attempts, 2);

            emulator.memory.sb(address, 42);
            emulator.display.address = 0x04000000;
            let prepared = false;
            let restored = false;
            emulator.prepareDisplayRestore = async () => {
                await waitAsync(0);
                assert.equal(emulator.memory.lbu(address), 42);
                prepared = true;
            };
            emulator.restoreDisplayFrame = async display => {
                assert.ok(prepared);
                assert.equal(emulator.memory.lbu(address), 31);
                assert.equal(display?.normal, frame.normal);
                assert.equal(display?.scanout?.address, 0x04088000);
                await waitAsync(0);
                restored = true;
            };
            await emulator.loadState();
            assert.ok(restored);

            emulator.captureDisplayFrame = () => undefined;
            await emulator.saveState(2);
            emulator.memory.sb(address, 43);
            emulator.prepareDisplayRestore = async () => {
                assert.equal(emulator.memory.lbu(address), 43);
            };
            restored = false;
            emulator.restoreDisplayFrame = display => {
                assert.equal(emulator.memory.lbu(address), 31);
                assert.equal(display, undefined);
                restored = true;
            };
            await emulator.loadState(2);
            assert.ok(restored);
        } finally {
            emulator.stop();
        }
    });

    it('preserves video memory after draining worker graphics during LoadExec', async () => {
        const emulator = new Emulator(createMemory());
        emulator.start();
        try {
            const previous = emulator.context;
            const address = 0x08001000;
            const vram = Memory.DEFAULT_FRAME_ADDRESS + 0x400;
            emulator.memory.sb(address, 31);
            const files = new MemoryVfs();
            files.addFile('/replacement.elf', Uint8Array.of(0x7f, 0x45, 0x4c, 0x46).buffer);
            previous.fileManager.mount('host0', files);
            let prepared = false;
            emulator.prepareDisplayRestore = async () => {
                await waitAsync(0);
                assert.equal(emulator.context, previous);
                assert.ok(!previous.threadManager.running);
                assert.equal(emulator.memory.lbu(address), 31);
                emulator.memory.sw(vram, 0x13572468);
                prepared = true;
            };
            emulator['_loadAndExecuteAsync'] = async () => {
                assert.ok(prepared);
                assert.equal(emulator.memory.lbu(address), 0);
                assert.equal(emulator.memory.lwu(vram), 0x13572468);
            };
            assert.equal(await previous.loadExec?.('host0:/replacement.elf', undefined), 0);
            emulator.start();
            assert.equal(emulator.memory.lwu(vram), 0);
        } finally {
            emulator.stop();
        }
    });

    it('resolves relative host0 paths beside the replacement executable after sceKernelLoadExec', async () => {
        const emulator = new Emulator(createMemory());
        emulator.start();
        try {
            const disc = new MemoryVfs();
            disc.addFile('/PSP_GAME/USRDIR/SYSTEM/sample.prx', Uint8Array.from(readFileSync('data/samples/displayWait.prx')).buffer);
            disc.addFile('/PSP_GAME/USRDIR/SYSTEM/config.ini', Uint8Array.of(42).buffer);
            disc.addFile('/PSP_GAME/USRDIR/common.ini', Uint8Array.of(99).buffer);
            const host = new MemoryVfs();
            host.addFile('config.ini', Uint8Array.of(7).buffer);
            host.addFile('/config.ini', Uint8Array.of(8).buffer);
            emulator.fileManager.mount('disc0', disc).mount('host0', host);

            const read = async (path: string) => {
                const uri = emulator.fileManager.resolveGuestPath(path, new Uri('ms0:/other'));
                const file = await emulator.fileManager.openAsync(uri!.path, FileOpenFlags.Read, 0);
                try {
                    return new Uint8Array(await file.entry.readAllAsync())[0];
                } finally {
                    file.close();
                }
            };
            assert.equal(await read('host0:config.ini'), 7);
            assert.equal(await emulator.context.loadExec?.('disc0:/PSP_GAME/USRDIR/SYSTEM/sample.prx', undefined), 0);
            assert.equal(await read('host0:config.ini'), 42);
            assert.equal(await read('host0:../common.ini'), 99);
            assert.equal(await read('host0:/config.ini'), 8);
        } finally {
            emulator.stop();
        }
    });

    it('persists and rediscovers only the active executable’s slots after sceKernelLoadExec', async () => {
        const emulator = new Emulator(createMemory());
        emulator.persistSaveStates = true;
        emulator.start();
        try {
            const storage = emulator['storageVfs'];
            const checkPaths = storage.filterExistingPaths.bind(storage);
            storage.filterExistingPaths = async paths => {
                // IndexedDB yields to the scheduler before the main thread starts.
                emulator.context.threadManager.eventOcurredCallback();
                return checkPaths(paths);
            };
            const files = new MemoryVfs();
            for (const name of ['displayWait', 'cubevfpu']) {
                files.addFile('/' + name + '.prx', Uint8Array.from(readFileSync('data/samples/' + name + '.prx')).buffer);
            }
            emulator.fileManager.mount('host0', files);
            const launch = async (name: string) => {
                assert.equal(await emulator.context.loadExec?.('host0:/' + name + '.prx', undefined), 0);
            };
            const slots: boolean[] = [];
            emulator.onStateSlotsChanged = () => slots.push(emulator.hasStateInSlot(3));
            await launch('displayWait');
            const address = 0x09001000;
            emulator.memory.sb(address, 67);
            await emulator.saveState(3);
            await launch('cubevfpu');
            assert.ok(!emulator.hasStateInSlot(3));
            await launch('displayWait');
            assert.ok(emulator.hasStateInSlot(3));
            assert.equal(slots.join(','), 'false,false,true');
            assert.equal(emulator.memory.lbu(address), 0);
            await emulator.loadState(3);
            assert.equal(emulator.memory.lbu(address), 67);
        } finally {
            emulator.stop();
        }
    });

    it('can restore a disc snapshot requested before the launcher loads its replacement executable', async () => {
        const source = new Emulator(createMemory(), 'loadexec-snapshot-source');
        const target = new Emulator(createMemory(), 'loadexec-snapshot-target');
        const launcher = 'disc0:/PSP_GAME/SYSDIR/BOOT.BIN';
        const replacement = 'disc0:/PSP_GAME/USRDIR/GAME.BIN';
        const disc = new MemoryVfs();
        const launcherBytes = Uint8Array.from(readFileSync('data/samples/cubevfpu.prx')).buffer;
        const replacementBytes = Uint8Array.from(readFileSync('data/samples/displayWait.prx')).buffer;
        disc.addFile('/PSP_GAME/USRDIR/GAME.BIN', replacementBytes);
        try {
            for (const emulator of [source, target]) {
                emulator.persistSaveStates = true;
                emulator.start();
                emulator.setPaused(true);
                emulator['discId'] = 'TEST81111';
                emulator.context.umdMedia = {inserted: true};
                emulator.fileManager.mount('disc0', disc);
                await emulator['_loadAndExecuteAsync'](MemoryAsyncStream.fromArrayBuffer(launcherBytes), launcher);
            }
            const address = 0x09001000;
            assert.equal(await source.context.loadExec!(replacement, undefined), 0);
            source.memory.sb(address, 67);
            const snapshot = await source.captureSnapshot();
            const restartError = await assert.catchExceptionAsync(() => source.captureRestartState());
            assert.ok(String(restartError).includes('active PSP executable has changed'));

            const cancelled = assert.catchExceptionAsync(() => target.restoreSnapshot(snapshot));
            assert.ok(target.ejectDisc());
            assert.ok(String(await cancelled).includes('active disc changed'));
            target.context.umdMedia!.inserted = true;

            const restored = target.restoreSnapshot(snapshot).then(() => undefined, error => error);
            assert.equal(target.context.executablePath, launcher);
            assert.equal(target.memory.lbu(address), 0);
            // Guest syscalls track native promises as host work until LoadExec finishes.
            assert.equal(await PromiseFast.ensure(target.context.loadExec!(replacement, undefined)), 0);
            const error = await restored;
            if (error) throw error;
            assert.equal(target.context.executablePath, replacement);
            assert.equal(target.memory.lbu(address), 67);
            assert.ok(target['pauseRequested']);
        } finally {
            source.stop();
            target.stop();
        }
    });

    for (const backend of ['javascript', 'wasm'] as const) it(`reuses unchanged ${backend} code after a restore`, async () => {
        const emulator = new Emulator();
        emulator.cpuConfig.backend = backend;
        emulator.start();
        try {
            emulator.context.symbolLookup = {getSymbolAt: () => null};
            const unchanged = 0x08001000;
            const changing = 0x08002000;
            const uncached = 0x40000000;
            const body = [
                0x24080002, // addiu t0, zero, 2
                0x2508ffff, // addiu t0, t0, -1
                0x1d00fffe, // bgtz t0, -2
                0x24420001, // addiu v0, v0, 1
                0x03e00008, // jr ra
                0,
            ];
            for (const address of [unchanged, changing]) {
                body.forEach((word, index) => emulator.memory.sw((address + index * 4) | uncached, word));
            }
            const state = emulator.context.threadManager.create('code restore', unchanged, 10).state;
            state.RA = CpuSpecialAddresses.EXIT_THREAD;
            const run = (address: number) => {
                state.setPC(address);
                state.setGPR(2, 0);
                state.getFunction(address).execute(state);
                return state.getGPR(2);
            };
            const compilations = emulator.cpuConfig.compilation.javascript;

            assert.equal(run(unchanged), 2);
            await emulator.saveState();
            emulator.memory.sw((changing + 12) | uncached, 0x24420002); // addiu v0, v0, 2
            assert.equal(run(changing), 4);
            if (backend === 'wasm') assert.equal(emulator.cpuConfig.compilation.wasmEmission.count, 2);
            const beforeRestore = compilations.count;

            await emulator.loadState();
            assert.equal(run(unchanged), 2);
            assert.equal(compilations.count, beforeRestore);
            assert.equal(run(changing), 2);
            assert.equal(compilations.count, beforeRestore + 1);
        } finally {
            emulator.stop();
        }
    });

    it('rebinds the display canvas in states saved before the WebGPU migration', () => {
        const previous = {webglcanvas: {}};
        const bindings = new StateBindings(previous, {webglCanvas: previous.webglcanvas});
        const data = encodeState(previous, bindings, 'test', 0, false);
        const canvas = {};
        const current = {webgpuCanvas: canvas};
        decodeState(data, new StateBindings(current, {webgpuCanvas: canvas}), 'test').restore();
        assert.equal(current.webgpuCanvas, canvas);
        assert.ok(!('webglcanvas' in current));
    });

    it('tracks the first GE draw after loading a save from before the render target cache', () => {
        const previous = freshHleRuntime(), current = freshHleRuntime();
        try {
            const oldGpu = previous.context.gpu;
            for (const key of ['trackedTargetRegisters', 'trackedTargetSprite', 'trackedTargetTranslation']) {
                Reflect.deleteProperty(oldGpu, key);
            }
            const base = Memory.DEFAULT_FRAME_ADDRESS + 0x44000;
            const data = oldGpu.state.data;
            data[GpuOpCodes.FRAMEBUFPTR] = base;
            data[GpuOpCodes.FRAMEBUFWIDTH] = 512;
            data[GpuOpCodes.REGION2] = data[GpuOpCodes.SCISSOR2] = (271 << 10) | 479;
            const game = 'before-ge-target-cache';
            const saved = encodeState(previous.context,
                new StateBindings(previous.context, previous.emulator['stateReferences']()), game, 0, false);

            const gpu = current.context.gpu;
            decodeState(saved, current.bindings, game).restore();
            assert.equal(gpu.readsRenderTarget(base, 2), false);
            gpu.trackRenderTargets(gpu.state.data, PrimitiveType.Triangles);
            assert.equal(gpu.readsRenderTarget(base, 2), true);
            assert.equal(gpu.readsRenderTarget(base - 2, 2), false);
        } finally {
            current.emulator.stop();
            previous.emulator.stop();
        }
    });

    it('restores saves with the smaller GE render target cache into the current renderer', async () => {
        const previous = freshHleRuntime(), current = freshHleRuntime();
        try {
            const oldGpu = previous.context.gpu;
            const game = 'ge-cache', height = (319 << 10) | 511;
            const save = (length: number) => {
                Object.defineProperty(oldGpu, 'trackedTargetRegisters', {value: new Uint32Array(length).fill(7)});
                return encodeState(previous.context,
                    new StateBindings(previous.context, previous.emulator['stateReferences']()), game, 0, false);
            };
            oldGpu.state.data[GpuOpCodes.REGION2] = height;
            oldGpu['trackedTargetSprite'] = 1;

            const gpu = current.context.gpu, registers = gpu['trackedTargetRegisters'];
            registers.fill(0xffffffff);
            decodeState(save(12), current.bindings, game).restore();
            assert.equal(gpu.state.data[GpuOpCodes.REGION2], height);
            assert.equal(gpu['trackedTargetRegisters'], registers);
            assert.equal(registers.length, 15);
            assert.equal(registers[11], 7);
            assert.equal(registers[12] | registers[13] | registers[14], 0);
            assert.equal(gpu['trackedTargetSprite'], -1);

            decodeState(save(15), current.bindings, game).restore();
            assert.equal(registers[14], 7);
            assert.equal(gpu['trackedTargetSprite'], 1);

            const error = await assert.catchExceptionAsync(() => decodeState(save(13), current.bindings, game));
            assert.equal((error as Error).message, 'Invalid or incompatible save state.');
        } finally {
            current.emulator.stop();
            previous.emulator.stop();
        }
    });

    it('resumes a SAS VAG voice created after the runtime started', () => {
        const freshRuntime = () => {
            const root = {source: null as VagSoundSource | null, samples: new Uint8Array(32)};
            return {root, bindings: new StateBindings(root, {})};
        };
        const original = freshRuntime();
        // Use predictive ADPCM blocks with a loop so both the cursor and filter history matter.
        original.root.samples.set([0x24, 6, ...Array(14).fill(0x24), 0x34, 3, ...Array(14).fill(0x8c)]);
        const source = VagSoundSource.fromSasBlocks(Stream.fromUint8Array(original.root.samples), true);
        original.root.source = source;
        for (let sample = 0; sample < 35; sample++) source.getNextSample();

        const bytes = encodeState(original.root, original.bindings, 'PSP00001', 10, true);
        const expected = Array.from({length: 160}, () => source.getNextSample().left);
        const next = freshRuntime();
        decodeState(bytes, next.bindings, 'PSP00001').restore();

        const restored = next.root.source!;
        assert.ok(restored instanceof VagSoundSource);
        assert.equal(Array.from({length: expected.length}, () => restored.getNextSample().left).join(','), expected.join(','));
    });

    it('rebinds a persisted graph to a new runtime and preserves shared memory', () => {
        const freshRuntime = () => {
            const memory = new Uint8Array(2 * 1024 * 1024);
            const counter = {value: 0};
            const root = {
                memory, counter, readCounter: () => counter.value,
                add: undefined as ((amount: number) => void) | undefined,
                views: new Map<object, Uint8Array>(), weak: new WeakMap<object, Uint8Array>(),
            };
            return {root, memory, bindings: new StateBindings(root, {})};
        };

        const original = freshRuntime();
        const view = original.memory.subarray(4096, 4100);
        view[0] = 45;
        original.root.counter.value = 52;
        original.root.views.set(original.root.counter, view);
        original.root.weak.set(original.root.counter, view);
        original.root.add = addToCounter(original.root.counter);
        const bytes = encodeState(original.root, original.bindings, 'PSP00001', 10, true);
        assert.ok(bytes.byteLength < 8192);

        const next = freshRuntime();
        next.memory[8192] = 21;
        const checkpoint = decodeState(bytes, next.bindings, 'PSP00001');
        assert.equal(next.memory[8192], 21);
        checkpoint.restore();
        assert.equal(next.memory[4096], 45);
        assert.equal(next.memory[8192], 0);
        const restoredView = next.root.views.get(next.root.counter);
        assert.ok(restoredView === next.root.weak.get(next.root.counter));
        assert.ok(restoredView?.buffer === next.memory.buffer);
        next.root.add!(8);
        assert.equal(next.root.readCounter(), 60);
        assert.equal(original.root.readCounter(), 52);
    });

    it('rejects a checkpoint for a different game before restoring it', () => {
        const root = {value: 21};
        const bindings = new StateBindings(root, {});
        const bytes = encodeState(root, bindings, 'PSP00001', 10, false);
        root.value = 63;
        let failed = false;
        try { decodeState(bytes, bindings, 'PSP00002'); }
        catch { failed = true; }
        assert.ok(failed);
        assert.equal(root.value, 63);
    });

    it('saves and restores shared RAM in session checkpoints', () => {
        const ram = new SharedArrayBuffer(4 * 1024 * 1024);
        const bytes = new Uint8Array(ram);
        const words = new Uint32Array(ram);
        words[2048] = 0x12345678;
        const state = new SaveState({bytes, words}, []);

        words[2048] = 0;
        bytes[4096] = 42;
        state.restore();
        assert.equal(words[2048], 0x12345678);
        assert.equal(bytes[4096], 0);
    });

    it('keeps persistent saves compatible between shared and ordinary RAM', () => {
        const size = 2 * 1024 * 1024;
        const layouts = [new ArrayBuffer(size), new SharedArrayBuffer(size)];
        for (const [index, ram] of layouts.entries()) {
            const root = {bytes: new Uint8Array(ram), word: new DataView(ram, 8192, 4)};
            root.word.setUint32(0, 0x12345678, true);
            const state = encodeState(root, new StateBindings(root, {}), 'memory', 10, true);
            assert.ok(state.byteLength < 8192);

            const target = layouts[1 - index];
            const next = {bytes: new Uint8Array(target), word: new DataView(target, 8192, 4)};
            next.bytes.fill(42);
            decodeState(state, new StateBindings(next, {}), 'memory').restore();

            assert.equal(next.bytes.buffer, target);
            assert.equal(next.word.buffer, target);
            assert.equal(next.word.getUint32(0, true), 0x12345678);
            assert.equal(next.bytes[4096], 0);
        }
    });

    it('recreates Wasm register memory for a thread that did not exist at launch', () => {
        const freshRuntime = () => {
            const root = {
                fixed: new WebAssembly.Memory({initial: 1, maximum: 1}),
                thread: undefined as {gpr: Int32Array; fpr: Float32Array; registers: WebAssembly.Memory} | undefined,
            };
            return {root, bindings: new StateBindings(root, {})};
        };
        const original = freshRuntime();
        const registers = new WebAssembly.Memory({initial: 1, maximum: 1});
        const gpr = new Int32Array(registers.buffer, 0, 32);
        const fpr = new Float32Array(registers.buffer, 0, 32);
        original.root.thread = {gpr, fpr, registers};
        gpr[2] = 0x3f800000;
        const data = encodeState(original.root, original.bindings, 'PSP00001', 10, true);

        const next = freshRuntime();
        const fixed = next.root.fixed;
        decodeState(data, next.bindings, 'PSP00001').restore();

        const thread = next.root.thread!;
        assert.equal(next.root.fixed, fixed);
        assert.ok(thread.registers instanceof WebAssembly.Memory);
        assert.ok(thread.registers !== registers);
        assert.equal(thread.gpr.buffer, thread.registers.buffer);
        assert.equal(thread.fpr.buffer, thread.registers.buffer);
        assert.equal(thread.gpr[2], 0x3f800000);
        assert.equal(thread.fpr[2], 1);
        thread.gpr[2] = 0x40000000;
        assert.equal(thread.fpr[2], 2);
        assert.equal(gpr[2], 0x3f800000);
    });

    it('moves a wall-clock RTC to guest time on load and preserves the new epoch on subsequent loads', async () => {
        const emulator = new Emulator(createMemory());
        emulator.start();
        try {
            emulator.context.symbolLookup = {getSymbolAt: () => null};
            const {rtc, threadManager} = emulator.context;
            // Browser saves used to have no clock attached to the RTC.
            rtc['clock'] = undefined;
            await emulator.saveState();
            await emulator.loadState();
            const before = rtc.getCurrentUnixMicroseconds();
            threadManager.clock.advanceMicroseconds(12345);
            assert.equal(rtc.getCurrentUnixMicroseconds() - before, 12345);
            const epoch = () => rtc.getCurrentUnixMicroseconds() - Math.floor(threadManager.clock.microseconds);
            const savedEpoch = epoch();
            await emulator.saveState(2);
            await emulator.loadState(2);
            assert.equal(epoch(), savedEpoch);
        } finally {
            emulator.stop();
        }
    });

    it('keeps the current console nickname when restoring a state', async () => {
        const emulator = new Emulator(createMemory());
        emulator.start();
        try {
            const {netManager} = emulator.context;
            emulator.context.symbolLookup = {getSymbolAt: () => null};
            emulator.setNickname('Old name');
            await emulator.saveState();
            emulator.setNickname('New name');
            await emulator.loadState();

            const {call, memory} = syscallFixture(false, emulator.context);
            const address = 0x08830000;
            assert.equal(call('sceUtility', 0x34B78343, 1, address, 128), 0);
            assert.equal(memory.getPointerStream(address, 128)!.readStringz(), 'New name');
            assert.equal(netManager.adhocNickname, 'New name');
        } finally {
            emulator.stop();
        }
    });

    it('keeps the active RAM mode when restoring states with different cache contents', async () => {
        const emulator = new Emulator(createMemory());
        emulator.start();
        try {
            emulator.context.symbolLookup = {getSymbolAt: () => null};
            const address = 0x08001000, alias = address | 0x40000000;
            const memory = emulator.memory;
            memory.sw(address, 11);
            assert.equal(memory.lw(alias), 0);
            await emulator.saveState();
            emulator.cpuConfig.emulateDataCache = false;
            await emulator.loadState();
            assert.equal(memory.lw(alias), 11);
            memory.sw(address, 12);
            assert.equal(memory.lw(alias), 12);
            await emulator.saveState(2);
            emulator.cpuConfig.emulateDataCache = true;
            await emulator.loadState(2);
            memory.sw(address, 13);
            assert.equal(memory.lw(alias), 12);
            await emulator.loadState();
            assert.equal(memory.lw(alias), 0);
            assert.equal(memory.lw(address), 11);
        } finally {
            emulator.stop();
        }
    });

    it('captures persistent state once and keeps the new snapshot if the card write fails', async () => {
        const emulator = new Emulator(createMemory());
        emulator.start();
        try {
            const context = emulator.context;
            context.symbolLookup = {getSymbolAt: () => null};
            const bindings = new StateBindings(context, emulator['stateReferences']());
            emulator['persistentState'] = {game: 'capture', directory: 'PSP/SAVESTATES/CAPTURE/', bindings, available: new Map()};
            const storage = emulator['storageVfs'];
            const address = 0x08001000;
            let visits = 0;
            const callback = restoreStateCallback('test.saveState.add', () => {
                visits++;
                return {value: 0};
            });
            Object.assign(context, {callback});
            emulator.memory.sb(address, 17);
            storage.replaceFilesAsync = async () => {
                // The guest can run again before IndexedDB rejects the write.
                emulator.memory.sb(address, 42);
                throw new Error('card full');
            };
            const error = await assert.catchExceptionAsync(() => emulator.saveState(3));
            assert.ok(String(error).includes('session only'));
            assert.equal(visits, 1);
            assert.equal(emulator.memory.lbu(address), 42);
            assert.ok(emulator.hasStateInSlot(3));
            await emulator.loadState(3);
            assert.equal(emulator.memory.lbu(address), 17);
            emulator.memory.sb(address, 93);
            await emulator.loadState(3);
            assert.equal(emulator.memory.lbu(address), 17);
        } finally {
            emulator.stop();
        }
    });

    it('keeps a live fallback when encoding fails or an open card file would need to be reopened', async () => {
        const emulator = new Emulator(createMemory());
        emulator.start();
        try {
            const context = emulator.context;
            context.symbolLookup = {getSymbolAt: () => null};
            const bindings = new StateBindings(context, emulator['stateReferences']());
            emulator['persistentState'] = {game: 'fallback', directory: 'PSP/SAVESTATES/FALLBACK/', bindings, available: new Map()};
            const storage = emulator['storageVfs'];
            const file = await storage.openPromiseAsync('live.dat', FileOpenFlags.Create | FileOpenFlags.Write, 0);
            const root = Object.assign(context, {file, callback: undefined as (() => number) | undefined});
            let writes = 0;
            storage.replaceFilesAsync = async () => { writes++; throw new Error('card offline'); };
            const unavailable = await assert.catchExceptionAsync(() => emulator.saveState());
            assert.ok(String(unavailable).includes('session only'));
            assert.equal(writes, 1);
            storage.openPromiseAsync = async () => { throw new Error('cannot reopen file'); };
            await emulator.loadState();
            assert.equal(root.file, file);
            file.close();
            Reflect.deleteProperty(root, 'file');

            root.callback = () => 37;
            const unsupported = await assert.catchExceptionAsync(() => emulator.saveState());
            assert.ok(String(unsupported).includes('session only'));
            assert.equal(writes, 1);
            root.callback = () => 99;
            await emulator.loadState();
            assert.equal(root.callback(), 37);
        } finally {
            emulator.stop();
        }
    });

    it('groups slots by game ID, preserves the executable name and prefers grouped states over flat files', async () => {
        const emulator = new Emulator(createMemory());
        emulator.persistSaveStates = true;
        emulator.start();
        try {
            const card = emulator['storageVfs'];
            const folder = 'PSP/SAVESTATES/';
            const id = 'TEST-00001';
            const address = 0x08001000;
            emulator.context.symbolLookup = {getSymbolAt: () => null};
            emulator.context.gameId = id;
            const prepare = () => emulator['preparePersistedState'](Uint8Array.of(1, 2).buffer);
            await prepare();
            const game = emulator['persistentState']!.game;
            assert.ok(game.startsWith(id + '-'));
            emulator.memory.sb(address, 12);
            await emulator.saveState();
            const root = await card.browseAsync(folder.slice(0, -1));
            assert.equal(root.length, 1);
            assert.ok(root[0].isDirectory);
            assert.equal(root[0].name, id);
            const file = game + '.state';
            const previous = await card.readAllAsync(folder + id + '/' + file);
            // Simulate a state made by an older player, then save the same slot again.
            await card.replaceFilesAsync([{path: folder + file, data: previous}, {path: folder + id + '/' + file, data: null}]);
            await prepare();
            emulator.memory.sb(address, 0);
            await emulator.loadState();
            assert.equal(emulator.memory.lbu(address), 12);
            emulator.memory.sb(address, 34);
            await emulator.saveState();
            await emulator.saveState(3);
            await prepare();
            emulator.memory.sb(address, 0);
            await emulator.loadState();
            assert.equal(emulator.memory.lbu(address), 34);
            assert.ok(emulator.hasStateInSlot(3));
            const names = (await card.browseAsync(folder + id)).map(file => file.name).sort();
            assert.equal(names.join(), [file, game + '-slot-3.state'].sort().join());
            await emulator['preparePersistedState'](Uint8Array.of(1, 3).buffer);
            assert.ok(!emulator.hasSavedState && !emulator.hasStateInSlot(3));
        } finally {
            emulator.stop();
        }
    });

    it('updates slot availability after another device publishes a state during play', async () => {
        const emulator = new Emulator(createMemory());
        emulator.start();
        try {
            const bindings = new StateBindings(emulator.context, emulator['stateReferences']());
            emulator['persistentState'] = {game: 'refresh', directory: 'PSP/SAVESTATES/REFRESH/', bindings,
                available: new Map([[1, 'PSP/SAVESTATES/refresh.state']])};
            const card = emulator['storageVfs'];
            await card.replaceFilesAsync([{path: 'PSP/SAVESTATES/refresh-slot-3.state', data: new ArrayBuffer(8)}]);
            await emulator.refreshStateSlots();
            assert.ok(!emulator.hasStateInSlot(1));
            assert.ok(emulator.hasStateInSlot(3));
        } finally {
            emulator.stop();
        }
    });

    it('restores a grown user heap and its allocation statistics from a save slot', async () => {
        const emulator = new Emulator(createMemory());
        emulator.persistSaveStates = true;
        emulator.start();
        emulator.setPaused(true);
        const {context, memory} = emulator;
        const {threadManager, memoryManager} = context;
        const thread = threadManager.create('Saved heap', CpuSpecialAddresses.EXIT_THREAD, 0x20, 0x2000);
        const threadId = thread.id = threadManager.threadUids.allocate(thread);
        const guest = () => syscallFixture(false, context, threadManager.threadUids.get(threadId)!.state).call;
        const name = 0x08930100, info = name + 0x40;
        const library = 'sceHeap';
        try {
            context.symbolLookup = {getSymbolAt: () => null};
            await emulator['preparePersistedState'](Uint8Array.of(0x48, 0x45, 0x41, 0x50).buffer);
            memory.getPointerStream(name)!.writeStringz('Saved heap');
            const available = memoryManager.userPartition.getTotalFreeMemory();
            const call = guest();
            const heap = call(library, 0x7DE281C2, name, 4096, 1, 0);
            const allocation = call(library, 0xA8E102A0, heap, 4096);
            assert.ok(allocation > 0);
            memory.sw(allocation, 0x789abcde);
            await emulator.saveState(3);
            assert.equal(call(library, 0x70210B73, heap), 0);
            assert.equal(memoryManager.userPartition.getTotalFreeMemory(), available);

            await emulator.loadState(3);
            const restored = guest();
            assert.equal(memory.lwu(allocation), 0x789abcde);
            assert.equal(restored(library, 0x2A0C2009, heap, info), 0);
            assert.equal(memory.lwu(info), 8448);
            assert.equal(memory.lwu(info + 4), 1);
            assert.equal(memory.lwu(info + 12), 2);
            assert.equal(memory.lwu(info + 32), 4168);
            assert.equal(restored(library, 0x2ABADC63, heap, allocation), 0);
            assert.equal(memoryManager.userPartition.getTotalFreeMemory(), available - 4096);
        } finally {
            emulator.stop();
        }
    });

    it('restarts from a snapshot with guest state only and compiles Wasm on demand', async () => {
        const source = new Emulator(createMemory()), target = new Emulator(createMemory());
        const address = 0x08801000, words = [0x24020007, 0x03e00008, 0];
        let speculativeRequests = 0;
        for (const emulator of [source, target]) {
            emulator.cpuConfig.backend = 'wasm';
            emulator.persistSaveStates = true;
            emulator.cpuConfig.compileWasmRegions = (settings, regions, options) => {
                if (options?.optional) speculativeRequests++;
                return new WasmRegionCompiler(settings).compile(regions);
            };
            emulator.start();
            emulator.setPaused(true);
        }
        try {
            for (const emulator of [source, target]) {
                emulator.context.symbolLookup = {getSymbolAt: () => null};
                emulator.context.gameId = 'WASM-RESTART';
                await emulator['preparePersistedState'](Uint8Array.of(0x52, 0x53, 0x54).buffer);
            }
            source['launchStateGame'] = source['persistentState']!.game;
            words.forEach((word, index) => source.memory.sw(address + index * 4, word));
            const cache = source.context.threadManager.instructionCache;
            const blocks = cache.prepareWasmBlocks()!;
            cache.prepareWasmRegion(address, blocks);
            await blocks.flush();
            const state = source.context.threadManager['rootCpuState'];
            state.setPC(address);
            state.RA = CpuSpecialAddresses.EXIT_INTERRUPT;
            assert.ok(blocks.execute(state, 16));
            state.setPC(address);

            const checkpoint = await source.captureRestartState();
            const size = new DataView(checkpoint).getUint32(0, true);
            const header = JSON.parse(new TextDecoder().decode(new Uint8Array(checkpoint, 4, size)));
            assert.equal(header.wasmResumeBytes, undefined);

            // Older versions appended this profile as an ordinary buffer. It
            // remains valid input even though the restore never compiles from it.
            const hint = Int32Array.of(1, 1, address, words.length, 1, ...words, address);
            header.nodes.push({kind: 'buffer', size: hint.byteLength, pages: [[0, hint.byteLength]]});
            header.wasmResumeBytes = hint.byteLength;
            const legacyHeader = new TextEncoder().encode(JSON.stringify(header));
            const payload = new Uint8Array(checkpoint, 4 + size);
            const legacy = new Uint8Array(4 + legacyHeader.length + payload.length + hint.byteLength);
            new DataView(legacy.buffer).setUint32(0, legacyHeader.length, true);
            legacy.set(legacyHeader, 4);
            legacy.set(payload, 4 + legacyHeader.length);
            legacy.set(new Uint8Array(hint.buffer), legacy.length - hint.byteLength);

            await target.restoreSnapshot(legacy.buffer);
            const targetCache = target.context.threadManager.instructionCache;
            const targetBlocks = targetCache.prepareWasmBlocks()!;
            assert.equal(speculativeRequests, 0);
            assert.equal(targetBlocks.hasPendingOrCompiledEntry(address), false);
            assert.equal(targetBlocks.onDemandRegions, undefined);
            assert.equal(source['persistentState']!.available.size, 0);
            assert.equal(target['persistentState']!.available.size, 0);
            const restored = target.context.threadManager['rootCpuState'];
            assert.equal(restored.PC, address);
            assert.equal(restored.getGPR(2), 7);
            restored.setGPR(2, 0);
            targetCache.prepareWasmRegion(address, targetBlocks);
            await targetBlocks.flush();
            assert.ok(targetBlocks.execute(restored, 16));
            assert.equal(restored.getGPR(2), 7);
            assert.equal(target.cpuConfig.compilation.javascript.count, 0);
        } finally {
            target.stop();
            source.stop();
        }
    });

    it('writes and restores another persistent slot with Wasm selected', async () => {
        const emulator = new Emulator(createMemory());
        emulator.cpuConfig.backend = 'wasm';
        emulator.cpuConfig.compileWasmRegions = async () => [];
        emulator.persistSaveStates = true;
        emulator.start();
        emulator.setPaused(true);
        try {
            const {context, memory} = emulator;
            context.symbolLookup = {getSymbolAt: () => null};
            context.gameId = 'WASM-RESAVE';
            await emulator['preparePersistedState'](Uint8Array.of(0x57, 0x41, 0x53, 0x4d).buffer);
            const blocks = context.threadManager.instructionCache.prepareWasmBlocks()!;
            assert.ok(blocks.usesCompilerWorker);

            const address = 0x08001000;
            memory.sb(address, 42);
            await emulator.saveState(3);
            await emulator.loadState(3);
            assert.equal(blocks.onDemandRegions, undefined);

            memory.sb(address, 73);
            await emulator.saveState(4);
            assert.ok(emulator['persistentState']!.available.has(4));
            memory.sb(address, 0);
            await emulator.loadState(4);
            assert.equal(memory.lbu(address), 73);
        } finally {
            emulator.stop();
        }
    });

    it('loads portable states without reading the outgoing GPU state', async () => {
        const emulator = new Emulator(createMemory());
        emulator.persistSaveStates = true;
        emulator.start();
        emulator.setPaused(true);
        try {
            const {context, memory} = emulator;
            context.gameId = 'VRAM-RESTORE';
            context.symbolLookup = {getSymbolAt: () => null};
            await emulator['preparePersistedState'](Uint8Array.of(0x56, 0x52, 0x41, 0x4d).buffer);
            const address = Memory.DEFAULT_FRAME_ADDRESS + 0x1000;
            memory.sb(address, 31);
            await emulator.saveState(3);
            const data = await emulator['storageVfs'].readAllAsync(emulator['persistentState']!.available.get(3)!);
            memory.sb(address, 42);
            let reads = 0, releases = 0;
            memory.deferVramWrite(address, 4, 4, destination => {
                if (destination) {
                    reads++;
                    destination[0] = 50;
                }
                releases++;
            });
            let barriers = 0;
            memory.setVramAccessHandler(() => { barriers++; });
            let prepared = 0;
            emulator.prepareDisplayRestore = async () => { prepared++; };

            const damaged = data.slice(0, -1);
            let rejected = false;
            try {
                await emulator.restoreSnapshot(damaged);
            } catch {
                rejected = true;
            }
            assert.ok(rejected);
            assert.equal(prepared, 0);
            assert.equal(releases, 0);
            assert.equal(barriers, 0);

            const resetError = new Error('Renderer reset failed');
            emulator.prepareDisplayRestore = async () => { throw resetError; };
            let failure: unknown;
            try {
                await emulator.restoreSnapshot(data);
            } catch (error) {
                failure = error;
            }
            assert.equal(failure, resetError);
            assert.equal(releases, 0);
            assert.equal(barriers, 0);

            emulator.prepareDisplayRestore = async () => { prepared++; };
            await emulator.restoreSnapshot(data);
            assert.equal(prepared, 1);
            assert.equal(releases, 1);
            assert.equal(reads, 0);
            assert.equal(barriers, 0);
            memory.setVramAccessHandler();
            assert.equal(memory.lbu(address), 31);
        } finally {
            emulator.stop();
        }
    });

    it('saves and restores independent slots while preserving the original default slot', async () => {
        const emulator = new Emulator();
        emulator.start();
        try {
            emulator.context.symbolLookup = {getSymbolAt: () => null};
            const address = 0x08001000;
            emulator.memory.sb(address, 11);
            await emulator.saveState();
            emulator.memory.sb(address, 55);
            await emulator.saveState(5);
            assert.ok(emulator.hasSavedState);
            assert.ok(emulator.hasStateInSlot(5));
            assert.ok(!emulator.hasStateInSlot(2));
            await emulator.loadState();
            assert.equal(emulator.memory.lbu(address), 11);
            await emulator.loadState(5);
            assert.equal(emulator.memory.lbu(address), 55);
            emulator.memory.sb(address, 56);
            await emulator.saveState(5);
            await emulator.loadState(1);
            assert.equal(emulator.memory.lbu(address), 11);
            await emulator.loadState(5);
            assert.equal(emulator.memory.lbu(address), 56);
        } finally {
            emulator.stop();
        }
        assert.ok(!emulator.hasSavedState);
        assert.ok(!emulator.hasStateInSlot(5));
    });

    it('restores guest memory and a pending kernel wait after the semaphore changes', async () => {
        const emulator = new Emulator();
        emulator.start();
        try {
            const context = emulator.context;
            context.symbolLookup = {getSymbolAt: () => null};
            const manager = context.threadManager;
            const thread = manager.create('waiter', CpuSpecialAddresses.EXIT_THREAD, 10);
            thread.id = manager.threadUids.allocate(thread);
            const semaphores = manager.semaphores;
            const semaphore = semaphores.create('saved semaphore', 0, 0, 1);
            const address = 0x08001000;
            const vram = 0x04000000;
            const byte = emulator.memory.getPointerU8Array(address, 1);
            byte[0] = 123;
            let readbacks = 0;
            emulator.memory.deferVramWrite(vram, 4, 4, destination => {
                if (destination) {
                    destination[0] = 45;
                    readbacks++;
                }
            });
            thread.state.fpr_i[2] = 0x7fc01234;
            thread.start();
            const wait = semaphores.wait(thread, semaphore, 1, null, AcceptCallbacks.NO);
            assert.ok(wait instanceof WaitingThreadInfo);
            thread.suspendUntilDone(wait as WaitingThreadInfo<number>);
            await emulator.saveState();
            assert.equal(readbacks, 1);

            for (let attempt = 0; attempt < 2; attempt++) {
                semaphores.signal(semaphore, 1, 10);
                assert.ok(thread.running);
                assert.equal(thread.waitType, 0);
                assert.equal(thread.waitId, 0);
                thread.stop('test advanced past the checkpoint');
                thread.state.fpr_i[2] = 0;
                byte[0] = 0;
                emulator.memory.sb(vram, 0);
                emulator.memory.sb(address + 0x1000, 88);
                await emulator.loadState();

                assert.equal(byte[0], 123);
                assert.equal(emulator.memory.lbu(vram), 45);
                assert.equal(readbacks, 1);
                assert.equal(emulator.memory.lbu(address + 0x1000), 0);
                assert.equal(thread.state.fpr_i[2], 0x7fc01234);
                assert.ok(!thread.running && thread.waitingPromise);
                const status = Stream.fromSize(104);
                status.writeUInt32(status.length);
                assert.equal(new ThreadManForUser(context).sceKernelReferThreadStatus(thread.id, status.sliceFrom(0)), 0);
                assert.equal(status.sliceFrom(0x44).readUInt32(), 3);
                assert.equal(status.sliceFrom(0x48).readUInt32(), semaphore);
                const run = Stream.fromSize(44);
                assert.equal(new ThreadManForUser(context).sceKernelReferThreadRunStatus(thread.id, run), 0);
                assert.equal(run.sliceFrom(4).readUInt32(), 4);
                assert.equal(run.sliceFrom(12).readUInt32(), 3);
                assert.equal(run.sliceFrom(16).readUInt32(), semaphore);
                assert.equal(run.sliceFrom(40).readUInt32(), 1);
                assert.equal(status.sliceFrom(100).readUInt32(), 1);
            }
        } finally {
            emulator.stop();
        }
        assert.ok(!emulator.hasSavedState);
    });
});
