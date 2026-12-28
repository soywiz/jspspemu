import {CpuConfig, CpuState, SyscallManager} from '../../src/core/cpu/cpu_core';
import {MipsAssembler} from '../../src/core/cpu/cpu_assembler';
import {CpuExecutor} from '../../src/core/cpu/cpu_executor';
import {getMemoryInstance, Memory} from '../../src/core/memory';
import {EmulatorContext} from '../../src/emu/context';
import {Emulator} from '../../src/emu/emulator';
import {StateBindings} from '../../src/emu/persistent_state';
import {Iso, SECTOR_SIZE} from '../../src/format/iso';
import {downloadFileAsync} from '../../src/global/async';
import {MemoryAsyncStream} from '../../src/global/stream';
import {ModuleManager} from '../../src/hle/manager/module';
import {sceUmdUser} from '../../src/hle/module/sceUmdUser';
import {SceKernelErrors} from '../../src/hle/SceKernelErrors';
import {assert, describe, it} from '../@microtest';
import {syscallFixture} from './syscallFixture';

describe('PSP peripheral and system dialog imports', () => {
    it('shares controller and GE operations with firmware driver imports', () => {
        const emulator = new Emulator();
        emulator.start();
        try {
            const {memory, threadManager, moduleManager} = emulator.context;
            const address = 0x08810000;
            const {state} = threadManager.create('device imports', address, 0x20);
            const call = (lib: string, nid: number, ...args: number[]) => {
                args.forEach((value, i) => state.setGPR(4 + i, value));
                const fn = moduleManager.getByName(lib).getByNid(nid);
                assert.ok(fn, lib + ' ' + nid.toString(16));
                fn.call(emulator.context, state);
                return state.V0 >>> 0;
            };
            call('sceCtrl_driver', 0x28e71a16, 1);
            assert.equal(call('sceCtrl', 0xf8ec18bd, address), 0);
            assert.equal(memory.lw(address), 1);
            assert.equal(call('sceCtrl', 0xf6e94ea3, 0), 1);
            assert.equal(call('sceCtrl_driver', 0x6d74bf08, 12), SceKernelErrors.ERROR_INVALID_VALUE);
            for (const nid of [0xc4aad55f, 0x2ba616af, 0x454455ac, 0xd073eca4, 0x9f3038ac, 0xbe30ced0]) {
                assert.equal(call('sceCtrl_driver', nid, address, -1), SceKernelErrors.ERROR_INVALID_SIZE);
            }
            for (const lib of ['sceGe_user', 'sceGe_driver']) {
                assert.equal(call(lib, 0x547ec5f0), Memory.EDRAM_SIZE);
                assert.equal(call(lib, 0x5d28a52b), Memory.EDRAM_SIZE);
                assert.equal(call(lib, 0xafe6c9ef, 0, 0, 0, 0), SceKernelErrors.ERROR_INVALID_POINTER);
                assert.equal(call(lib, 0x4b9554eb, -1, 1), call(lib, 0x03444eb4, -1, 1));
            }
            for (const nid of [0xd8633888, 0x2444ec4d, 0xd4d665c9, 0x1f226ba9, 0x1dda69ce]) {
                assert.equal(call('sceGe_driver', nid, 1024), SceKernelErrors.ERROR_INVALID_SIZE);
                assert.equal(call('sceGe_driver', nid, Memory.EDRAM_SIZE), 0);
            }
        } finally {
            emulator.stop();
        }
    });

    it('round-trips the UMD popup mode and clears only an aligned remote latch', () => {
        const emulator = new Emulator();
        emulator.start();
        try {
            const context = emulator.context;
            const memory = context.memory;
            const state = new CpuState(memory, new SyscallManager(context), new CpuConfig());
            const call = (name: string, nid: number, arg = 0, second = 0) => {
                const fn = context.moduleManager.getByName(name).getByNid(nid);
                assert.ok(fn);
                state.setGPR(4, arg);
                state.setGPR(5, second);
                state.setGPR(2, -1);
                fn.call(context, state);
                return state.V0 >>> 0;
            };
            assert.equal(call('sceImpose', 0xE0887BC8), 0);
            for (const mode of [1, 0, 7]) {
                assert.equal(call('sceImpose', 0x72189C48, mode), 0);
                assert.equal(call('sceImpose', 0xE0887BC8), mode);
            }
            const address = 0x08810004;
            assert.equal(call('sceImpose', 0x8f6e3518), 0);
            assert.equal(call('sceImpose', 0x967f6d4a, 90), 0);
            assert.equal(call('sceImpose_driver', 0x8f6e3518), 90);
            assert.equal(call('sceImpose', 0x9ba61b49), 0);
            context.battery.charging = false;
            context.battery.level = 0.5;
            for (const nid of [0x5557f4e2, 0xebc850ac, 0x4d849b71, 0xa516434b, 0x869eb4a8]) {
                memory.memset(address, 255, 8);
                assert.equal(call('sceImpose_driver', nid, address, address + 4), 0);
                assert.equal(memory.lw(address), 0);
                assert.equal(memory.lw(address + 4), 2);
            }
            assert.equal(call('scePower', 0xfd18a0ff), 1800);
            assert.equal(call('scePower', 0x94f5a53f), 900);
            assert.equal(call('scePower', 0xb999184c), 216);
            assert.equal(call('scePower', 0xe8e4e204), 72);
            assert.equal(call('scePower', 0x78a1a796), 0);
            context.battery.level = 0.12;
            assert.equal(context.battery.isLowBattery, true);
            context.battery.level = 0.04;
            assert.equal(call('scePower', 0x78a1a796), 1);
            assert.equal(call('scePower', 0xa85880d0), 0);
            assert.equal(call('scePower_driver', 0x766cd857, -2, 1), SceKernelErrors.PSP_POWER_ERROR_INVALID_SLOT);
            assert.equal(call('scePower', 0x315b8cb6, -1), SceKernelErrors.PSP_POWER_ERROR_INVALID_SLOT);
            for (const nid of [0x208db1bd, 0x219c58f1, 0x7e69eda4]) assert.equal(call('sceHprm', nid), 0);
            for (const nid of [0x2BCEC83E, 0x40D2F9F0, 0xe9b776be, 0xa3a87975, 0x5fc5e53b, 0x605dea7a, 0xa6e8d4f0, 0x8c728076, 0xf0aa1fb9]) {
                memory.memset(address - 4, 0xcc, 24);
                assert.equal(call('sceHprm', nid, 0), 0);
                assert.equal(call('sceHprm', nid, address + 1), 0);
                assert.equal(memory.lwu(address), 0xcccccccc);
                assert.equal(call('sceHprm_driver', nid, address), 0);
                for (let i = 0; i < 16; i++) assert.equal(memory.lbu(address + i), 0);
                assert.equal(memory.lbu(address - 1), 0xcc);
                assert.equal(memory.lbu(address + 16), 0xcc);
            }
            for (const nid of [0x6332AA39, 0x91E70E35, 0xF88155F6]) {
                assert.equal(call('sceUtility', nid, 1), SceKernelErrors.ERROR_UTILITY_WRONG_TYPE);
            }
        } finally {
            emulator.stop();
        }
    });
});

describe('sceUmdUser', () => {
    it('binds the wait queue stored in older portable states', () => {
        const emulator = new Emulator();
        emulator.start();
        try {
            const {context} = emulator;
            context.moduleManager.getByName('sceUmdUser');
            const bindings = new StateBindings(context, {});
            const path = '/"moduleManager"/"moduleWrappers"/"sceUmdUser"/"_modules"/"0"/"waiters"';
            assert.ok(bindings.objects.has(path + '/"entries"'));
        } finally {
            emulator.stop();
        }
    });

    for (const interpreted of [false, true]) {
        const backend = interpreted ? 'interpreter' : 'JavaScript JIT';
        it(`shares the MediaMan drive event flag with ThreadMan on the ${backend}`, () => {
            const emulator = new Emulator();
            emulator.interpreted = interpreted;
            emulator.start();
            const {context} = emulator;
            const {threadManager} = context;
            const resumeScheduler = threadManager.pauseForSnapshot();
            try {
                const controller = threadManager.create('MediaMan controller', 0, 0x20, 0x2000);
                const driverWaiter = threadManager.create('MediaMan driver wait', 0, 0x20, 0x2000);
                const eventWaiter = threadManager.create('MediaMan flag wait', 0, 0x20, 0x2000);
                const {call, memory} = syscallFixture(interpreted, context, controller.state);
                const driverCall = syscallFixture(interpreted, context, driverWaiter.state).call;
                const eventCall = syscallFixture(interpreted, context, eventWaiter.state).call;
                const kernel = (nid: number, ...args: number[]) => call('sceUmd', nid, ...args);
                const user = (nid: number, ...args: number[]) => call('sceUmdUser', nid, ...args);
                const thread = (nid: number, ...args: number[]) => call('ThreadManForUser', nid, ...args);
                const output = 0x08830000;
                const eventId = kernel(0xD2214D75);
                assert.ok(eventId > 0 && eventId < 0x80000000);
                assert.equal(kernel(0x3D0DECD5), eventId);
                memory.sw(output, 52);
                assert.equal(thread(0xA66B0120, eventId, output), 0);
                assert.equal(memory.getPointerStream(output + 4, 32)!.readStringz(), 'SceMediaManUser');
                assert.equal(memory.lwu(output + 36), 0x201);
                assert.equal(memory.lwu(output + 40), 0);
                assert.equal(memory.lwu(output + 44), 0x32);
                assert.equal(kernel(0xD45D1FE6), 0x32);

                kernel(0x6EDF57F1, 0x20);
                assert.equal(kernel(0xB7BF4C31), 0x12);
                assert.equal(thread(0x30FD48F0, eventId, 0x20, 1, output), SceKernelErrors.ERROR_KERNEL_EVENT_FLAG_POLL_FAILED);
                assert.equal(memory.lwu(output), 0x12);
                driverCall('sceUmd', 0x8EF08FCE, 0x20);
                eventCall('ThreadManForUser', 0x402FCF22, eventId, 0x20, 1, output, 0);
                assert.ok(driverWaiter.waitingPromise && eventWaiter.waitingPromise);
                kernel(0x230666E3, 0x20);
                assert.equal(user(0x6B4A146C), 0x32);
                assert.equal(driverWaiter.waitingPromise, null);
                assert.equal(eventWaiter.waitingPromise, null);
                assert.equal(driverWaiter.state.V0, 0);
                assert.equal(eventWaiter.state.V0, 0);
                assert.equal(memory.lwu(output), 0x32);

                assert.equal(thread(0x812346E4, eventId, ~0x20), 0);
                assert.equal(user(0x6B4A146C), 0x32);
                driverCall('sceUmdUser', 0x8EF08FCE, 0x20);
                eventCall('ThreadManForUser', 0x402FCF22, eventId, 0x20, 1, output, 0);
                assert.ok(driverWaiter.waitingPromise && eventWaiter.waitingPromise);
                assert.equal(kernel(0x18E225C8), 0);
                assert.equal(driverWaiter.state.V0 >>> 0, SceKernelErrors.ERROR_KERNEL_WAIT_CANCELLED);
                assert.equal(eventWaiter.state.V0 >>> 0, SceKernelErrors.ERROR_KERNEL_WAIT_CANCELLED);
                assert.equal(thread(0x30FD48F0, eventId, 0x20, 1, output), 0);
                assert.equal(memory.lwu(output), 0x32);

                kernel(0xAE53DC2D, 0x20);
                driverCall('sceUmd', 0x8DCFBA06, 0x20, 400);
                assert.ok(driverWaiter.waitingPromise);
                threadManager.clock.advanceMicroseconds(420);
                while (threadManager.clock.runDue()) { }
                assert.equal(driverWaiter.state.V0 >>> 0, SceKernelErrors.ERROR_KERNEL_WAIT_TIMEOUT);
                driverCall('sceUmd', 0x98AFBD10, 0x20, 0);
                assert.ok(driverWaiter.waitingPromise);
                kernel(0x982272FE, 0x20);
                assert.equal(driverWaiter.state.V0, 0);
                assert.equal(driverWaiter.waitingPromise, null);
            } finally {
                emulator.stop();
                resumeScheduler();
            }
        });

        it(`latches drive callback results and maps the older UMD errors on the ${backend}`, () => {
            const emulator = new Emulator();
            emulator.interpreted = interpreted;
            emulator.start();
            try {
                const {context} = emulator;
                const {call, memory, state} = syscallFixture(interpreted, context);
                const user = (nid: number, ...args: number[]) => call('sceUmdUser', nid, ...args);
                const kernel = (nid: number, ...args: number[]) => call('sceUmd', nid, ...args);
                const hook = 0x08830000, activate = hook + 0x40, deactivate = activate + 0x20, drive = deactivate + 0x20;
                memory.getPointerStream(drive, 8)!.writeStringz('disc0:');
                new MipsAssembler().assembleToMemory(memory, hook, [
                    'sw r4, 0(r5)', 'sw r28, 4(r5)', 'lw r8, 12(r5)', 'addiu r8, r8, 1',
                    'sw r8, 12(r5)', 'jr r31', 'lw r2, 8(r5)',
                ]);
                assert.equal(user(0x20628E6F), 0);
                assert.equal(kernel(0x9B22AED7, 0x80010087), 0);
                assert.equal(kernel(0x71F81482), 0x80010087);
                assert.equal(user(0x20628E6F), 0x8001007B);
                assert.equal(kernel(0x07E98AF8, 0x8001B006), 0);
                assert.equal(kernel(0x666580EA), 0x8001B006);
                assert.equal(user(0x20628E6F), 0x8001007C);
                for (const [current, legacy] of [
                    [0x8001005B, 0x80010024], [0x80010070, 0x80010062], [0x80010071, 0x80010067],
                    [0x80010074, 0x8001006E], [0x80010086, 0x8001B000], [0x80010087, 0x8001007B],
                    [0x8001B006, 0x8001007C], [0x80210003, 0x80210003], [0, 0],
                ]) assert.equal(kernel(0x040A7090, current), legacy);
                context.compiledSdkVersion = 0x06060110;
                assert.equal(user(0x20628E6F), 0x8001B006);
                assert.equal(kernel(0x040A7090, 0x80010070), 0x80010070);

                state.GP = 0x08838000;
                assert.equal(kernel(0x086DDC0D, hook, activate), 0);
                assert.equal(kernel(0x9B0F59CE, hook, activate), 0);
                state.GP = 0x08839000;
                assert.equal(kernel(0xD1C80E51, hook, deactivate), 0);
                assert.equal(kernel(0x2D81508D, hook, deactivate), 0);
                state.GP = 0x0883A000;
                memory.sw(deactivate + 8, 0x80210005);
                assert.equal(user(0xE83742BA, 1, drive), 0);
                assert.equal(memory.lwu(deactivate), 1);
                assert.equal(memory.lwu(deactivate + 4), 0x08839000);
                assert.equal(state.GP, 0x0883A000);
                assert.equal(user(0x20628E6F), 0x80210005);
                assert.equal(user(0x6B4A146C), 0x32);
                memory.sw(deactivate + 8, 0);
                assert.equal(kernel(0xE83742BA, 1, drive), 0);
                assert.equal(user(0x20628E6F), 0);
                assert.equal(user(0x6B4A146C), 0x12);

                memory.sw(activate + 8, 0x80010070);
                context.compiledSdkVersion = 0;
                assert.equal(user(0xC6183D47, 2, drive), 0);
                assert.equal(memory.lwu(activate), 2);
                assert.equal(memory.lwu(activate + 4), 0x08838000);
                assert.equal(state.GP, 0x0883A000);
                assert.equal(kernel(0x666580EA), 0x80010070);
                assert.equal(user(0x20628E6F), 0x80010062);
                assert.equal(user(0x6B4A146C), 0x12);
                assert.equal(user(0xC6183D47, 3, drive), SceKernelErrors.ERROR_ERRNO_INVALID_ARGUMENT);
                assert.equal(kernel(0x666580EA), 0x80010070);
                assert.equal(memory.lwu(activate + 12), 1);

                memory.sw(activate + 8, 0);
                assert.equal(kernel(0xC6183D47, 1, drive), 0);
                assert.equal(user(0x20628E6F), 0);
                assert.equal(user(0x6B4A146C), 0x32);
                kernel(0x319ED97C);
                assert.equal(user(0xC6183D47, 1, drive), 0);
                assert.equal(user(0x20628E6F), SceKernelErrors.ERROR_UMD_NO_DISC);
                assert.equal(memory.lwu(activate + 12), 2);
                kernel(0xBBB5F05C);
                assert.equal(user(0xE83742BA, 1, drive), 0);
                assert.equal(kernel(0x666580EA), SceKernelErrors.ERROR_UMD_NO_DISC);
                assert.equal(memory.lwu(deactivate + 12), 2);
                assert.equal(kernel(0x9B0F59CE, hook, activate), 0);
                kernel(0x72B1C5B5);
                assert.equal(kernel(0xC6183D47, 1, drive), 0);
                assert.equal(memory.lwu(activate + 12), 2);
                assert.equal(kernel(0xD1C80E51, hook, deactivate), 0);
                kernel(0x99CA645A);
                assert.equal(kernel(0xE83742BA, 1, drive), 0);
                assert.equal(memory.lwu(deactivate + 12), 2);
            } finally { emulator.stop(); }
        });

        it(`reports tray edges, wakes drive waiters, and retires the ejected disc on the ${backend}`, async () => {
            const image = await downloadFileAsync('data/samples/cube.iso');
            const source = new MemoryAsyncStream(image);
            const readImage = source.readChunkPromiseAsync.bind(source);
            let delayRead = false;
            let finishRead: (() => void) | undefined;
            source.readChunkPromiseAsync = (offset, length) => delayRead ? new Promise((resolve, reject) => {
                finishRead = () => { void readImage(offset, length).then(resolve, reject); };
            }) : readImage(offset, length);
            const iso = await Iso.fromStreamAsync(source);
            const path = 'PSP_GAME/PARAM.SFO';
            const markerOffset = iso.get(path).extent * SECTOR_SIZE;
            const replacementImage = image.slice(0);
            const originalByte = new Uint8Array(image)[markerOffset];
            const replacementByte = originalByte ^ 0xff;
            new Uint8Array(replacementImage)[markerOffset] = replacementByte;
            const replacement = await Iso.fromStreamAsync(new MemoryAsyncStream(replacementImage));
            const emulator = new Emulator();
            emulator.interpreted = interpreted;
            emulator.start();
            const {context} = emulator;
            context.symbolLookup = {getSymbolAt: () => null};
            const {threadManager} = context;
            const resumeScheduler = threadManager.pauseForSnapshot();
            try {
                const owner = threadManager.create('UMD callbacks', 0, 0x20, 0x2000);
                const waiter = threadManager.create('UMD media waiter', 0, 0x21, 0x2000);
                const reader = threadManager.create('UMD file reader', 0, 0x22, 0x2000);
                const {call, memory, state} = syscallFixture(interpreted, context, owner.state);
                const waitingCall = syscallFixture(interpreted, context, waiter.state).call;
                const umd = (nid: number, ...args: number[]) => call('sceUmdUser', nid, ...args);
                const syscon = (nid: number, ...args: number[]) => call('sceSyscon_driver', nid, ...args);
                const io = async (nid: number, ...args: number[]) => {
                    call('IoFileMgrForUser', nid, ...args);
                    const pending = owner.waitingPromise;
                    if (pending) await new Promise<void>((resolve, reject) => pending.thenFast(() => resolve(), reject));
                    return state.V0 >>> 0;
                };
                const gpioHandler = 0x08830000, umdHandler = gpioHandler + 0x40;
                const events = gpioHandler + 0x100, gpio = events + 16, name = gpio + 16, rawName = name + 64, output = rawName + 16;
                const assembler = new MipsAssembler();
                assembler.assembleToMemory(memory, gpioHandler, [
                    'sw r4, 0(r5)', 'sw r28, 4(r5)', 'lw r8, 8(r5)', 'addiu r8, r8, 1', 'jr r31', 'sw r8, 8(r5)',
                ]);
                assembler.assembleToMemory(memory, umdHandler, ['sw r5, 0(r6)', 'addu r2, r0, r0', 'jr r31', 'sw r4, 4(r6)']);
                state.GP = 0x0890f000;
                const setSwitch = 0xD6C2FD5F, readSwitch = 0x138747DE;
                assert.equal(syscon(readSwitch), 0);
                assert.equal(syscon(setSwitch, gpioHandler, gpio), 0);
                assert.equal(syscon(setSwitch, gpioHandler + 1, gpio), SceKernelErrors.ERROR_INVALID_POINTER);
                memory.getPointerStream(name, 64)!.writeStringz(`disc0:/${path}`);
                memory.getPointerStream(rawName, 16)!.writeStringz('umd0:');
                const callback = call('ThreadManForUser', 0xE81CAF8F, name, umdHandler, events);
                assert.equal(umd(0xAEE7404D, callback), 0);
                const notify = (switchValue: number, edges: number, umdFlags: number) => {
                    while (threadManager.clock.runDue()) { }
                    assert.equal(syscon(readSwitch), switchValue);
                    assert.equal(memory.lwu(gpio), switchValue);
                    assert.equal(memory.lwu(gpio + 4), 0x0890f000);
                    assert.equal(memory.lwu(gpio + 8), edges);
                    assert.equal(call('ThreadManForUser', 0x349D6D6C), 1);
                    for (let step = 0; step < 4 && owner.inCallback; step++) CpuExecutor.executeAtPCAsync(owner.state);
                    assert.ok(!owner.inCallback);
                    assert.equal(memory.lwu(events), umdFlags);
                    assert.equal(memory.lwu(events + 4), 1);
                };

                emulator.mountDisc(iso);
                notify(1, 1, 0x26);
                assert.equal(umd(0x46EBB729), 1);
                const file = await io(0x109F50BC, name, 1, 0);
                const raw = await io(0x109F50BC, rawName, 1, 0);
                assert.ok(file > 0 && file < 0x80000000 && raw > 0 && raw < 0x80000000);
                assert.equal(await io(0x6A638D83, file, output, 1), 1);
                assert.equal(memory.lbu(output), originalByte);
                assert.equal(umd(0x20628E6F), 0);
                await emulator.saveState();

                const readingCall = syscallFixture(interpreted, context, reader.state).call;
                memory.sb(output, 0xcc);
                delayRead = true;
                readingCall('IoFileMgrForUser', 0x6A638D83, file, output, 1);
                const pendingRead = reader.waitingPromise;
                assert.ok(pendingRead && finishRead);
                waitingCall('sceUmdUser', 0x8EF08FCE, 1);
                assert.ok(waiter.waitingPromise);
                assert.equal(emulator.ejectDisc(), true);
                assert.equal(emulator.ejectDisc(), false);
                finishRead!();
                delayRead = false;
                await new Promise<void>((resolve, reject) => pendingRead!.thenFast(() => resolve(), reject));
                assert.equal(reader.state.V0 >>> 0, SceKernelErrors.ERROR_UMD_NO_DISC);
                assert.equal(memory.lbu(output), 0xcc);
                notify(0, 2, 0x05);
                assert.equal(umd(0x46EBB729), 0);
                assert.equal(umd(0x6B4A146C), 1);
                assert.equal(waiter.waitingPromise, null);
                assert.equal(waiter.state.V0, 0);
                assert.equal(await io(0x109F50BC, name, 1, 0), SceKernelErrors.ERROR_UMD_NO_DISC);
                assert.equal(await io(0x6A638D83, file, output, 1), SceKernelErrors.ERROR_UMD_NO_DISC);
                assert.equal(await io(0x6A638D83, raw, output, 1), SceKernelErrors.ERROR_UMD_NO_DISC);
                assert.equal(memory.lbu(output), 0xcc);
                assert.equal(umd(0x20628E6F), 0);

                waitingCall('sceUmdUser', 0x8EF08FCE, 0x20);
                assert.ok(waiter.waitingPromise);
                context.compiledSdkVersion = 0x06060110;
                emulator.mountDisc(replacement);
                notify(1, 3, 0x36);
                assert.equal(umd(0x6B4A146C), 0x32);
                assert.equal(waiter.waitingPromise, null);
                assert.equal(waiter.state.V0, 0);
                assert.equal(await io(0x6A638D83, file, output, 1), SceKernelErrors.ERROR_UMD_NO_DISC);
                const newFile = await io(0x109F50BC, name, 1, 0);
                assert.equal(await io(0x6A638D83, newFile, output, 1), 1);
                assert.equal(memory.lbu(output), replacementByte);
                assert.equal(syscon(setSwitch, 0, 0), 0);
                assert.equal(emulator.ejectDisc(), true);
                while (threadManager.clock.runDue()) { }
                assert.equal(syscon(readSwitch), 0);
                assert.equal(memory.lwu(gpio + 8), 3);
                const drive = output + 32;
                memory.getPointerStream(drive, 8)!.writeStringz('disc0:');
                assert.equal(umd(0xC6183D47, 1, drive), 0);
                assert.equal(umd(0x20628E6F), SceKernelErrors.ERROR_UMD_NO_DISC);
                assert.equal(call('sceUmd', 0x666580EA), SceKernelErrors.ERROR_UMD_NO_DISC);

                await emulator.loadState();
                assert.equal(syscon(readSwitch), 1);
                assert.equal(umd(0x46EBB729), 1);
                assert.equal(umd(0x20628E6F), 0);
                assert.equal(await io(0x6A638D83, file, output, 1), 1);
                assert.equal(memory.lbu(output), new Uint8Array(image)[markerOffset + 1]);
            } finally {
                emulator.stop();
                resumeScheduler();
            }
        });
    }

    it('links UMD replacement controls and keeps them independent of drive activation', () => {
        const context = new EmulatorContext();
        context.memory = getMemoryInstance();
        const modules = new ModuleManager(context);
        modules.registerModule({sceUmdUser});
        const module = modules.getByName('sceUmdUser');
        const prohibit = module.getByNid(0x87533940), permit = module.getByNid(0xCBE9F02A);
        assert.ok(prohibit && permit);
        const umd = module.getInstance(sceUmdUser)!;
        const state = new CpuState(context.memory, new SyscallManager(context), new CpuConfig());
        assert.equal(umd.replacementAllowed, false);
        for (const fn of [prohibit, permit, permit, prohibit, prohibit]) {
            state.setGPR(2, -1);
            fn.call(context, state);
            assert.equal(state.V0, 0);
            assert.equal(umd.replacementAllowed, fn === permit);
            assert.equal(umd.sceUmdGetDriveStat(), 0x32);
        }
        permit.call(context, state);
        assert.equal(umd.sceUmdDeactivate(state, 1, 0), 0);
        prohibit.call(context, state);
        assert.equal(state.V0 >>> 0, SceKernelErrors.ERROR_UMD_NOT_READY);
        assert.equal(umd.replacementAllowed, true);
        assert.equal(umd.sceUmdGetDriveStat(), 0x12);
    });

    it('preserves the current drive state when deactivating in power-current mode', () => {
        const context = new EmulatorContext();
        context.memory = getMemoryInstance();
        const drive = 0x08810000;
        context.memory.getPointerStream(drive, 7)!.writeStringz('disc0:');
        const umd = new sceUmdUser(context);
        const state = new CpuState(context.memory, new SyscallManager(context), new CpuConfig());

        assert.equal(umd.sceUmdActivate(state, 1, drive), 0);
        assert.equal(umd.sceUmdDeactivate(state, 2, drive), 0);
        assert.equal(umd.sceUmdGetDriveStat(), 0x32);

        assert.equal(umd.sceUmdDeactivate(state, 1, drive), 0);
        assert.equal(umd.sceUmdGetDriveStat(), 0x12);
        assert.equal(umd.sceUmdDeactivate(state, 2, drive), 0);
        assert.equal(umd.sceUmdGetDriveStat(), 0x12);
    });
});
