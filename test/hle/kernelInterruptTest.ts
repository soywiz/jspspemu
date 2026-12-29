import {CpuSpecialAddresses} from '../../src/core/cpu/cpu_core';
import {CpuExecutor} from '../../src/core/cpu/cpu_executor';
import {PspInterrupts} from '../../src/core/interrupt';
import {Emulator} from '../../src/emu/emulator';
import {SceKernelErrors} from '../../src/hle/SceKernelErrors';
import {assert, describe, it} from '../@microtest';
import {syscallFixture} from './syscallFixture';

describe('Kernel interrupt imports', () => {
    it('runs an idle interrupt when the game has allocated all user RAM', () => {
        const emulator = new Emulator();
        emulator.start();
        try {
            const {memory, memoryManager, interruptManager} = emulator.context;
            const {userPartition, kernelPartition} = memoryManager;
            const userMemory = userPartition.allocateLow(userPartition.getMaxContiguousFreeMemory(), 'Game heap');
            const result = userMemory.low + 0x20;
            memory.sw(userMemory.low, 0x03e00008); // jr ra
            memory.sw(userMemory.low + 4, 0xacbd0000); // sw sp, 0(a1)

            const line = PspInterrupts.PSP_GE_INT;
            const handler = interruptManager.get(line).get(0);
            handler.address = userMemory.low;
            handler.argument = result;
            handler.enabled = true;

            const kernelFree = kernelPartition.getTotalFreeMemory();
            interruptManager.interrupt(line);
            const stackTop = memory.lwu(result);
            assert.ok(kernelPartition.contains(stackTop - 1));
            assert.equal(kernelPartition.getTotalFreeMemory(), kernelFree - 0x1000);
            assert.equal(userPartition.getTotalFreeMemory(), 0);

            memory.sw(result, 0);
            interruptManager.interrupt(line);
            assert.equal(memory.lwu(result), stackTop);
            assert.equal(kernelPartition.getTotalFreeMemory(), kernelFree - 0x1000);
        } finally {
            emulator.stop();
        }
    });

    for (const backend of ['javascript', 'interpreter', 'wasm'] as const) {
        it(`reads the shared CPU cycle counter and tracks its rollover on ${backend}`, async () => {
            const emulator = new Emulator();
            emulator.cpuConfig.backend = backend;
            emulator.start();
            const {context} = emulator;
            const {threadManager} = context;
            const resumeScheduler = threadManager.pauseForSnapshot();
            try {
                const kernel = 'InterruptManagerForKernel', clock = threadManager.clock;
                const thread = threadManager.create('CPU counter', 0, 0x20);
                const other = threadManager.create('Other CPU counter reader', 0, 0x20);
                const {memory, state, call} = syscallFixture(backend === 'interpreter', context, thread.state);
                const second = syscallFixture(backend === 'interpreter', context, other.state);
                const raw = 0x30C08374, wide = 0xF9E06DF1, cached = 0xE6FB16E3;
                const entry = 0x08830000, setCountEntry = entry + 0x40;
                const readCompareEntry = entry + 0x50;
                const install = (address: number, words: number[]) => {
                    words.forEach((word, index) => memory.sw(address + index * 4, word));
                };
                const run = (address: number) => {
                    state.RA = CpuSpecialAddresses.EXIT_INTERRUPT;
                    state.setPC(address);
                    CpuExecutor.executeAtPC(state);
                };
                install(setCountEntry, [0x40844800, 0x03e00008, 0]); // mtc0 a0, COUNT; jr ra; nop
                install(readCompareEntry, [0x40025800, 0x03e00008, 0]); // mfc0 v0, COMPARE; jr ra; nop
                const setCount = (value: number) => { state.setGPR(4, value); run(setCountEntry); };
                const readCompare = () => { run(readCompareEntry); return state.V0 >>> 0; };
                install(entry, [
                    0x40084800, 0, 0, 0,       // mfc0 t0, COUNT; nop; nop; nop
                    0x40094800,                // Four cycles after the first read.
                    0x10000003, 0x400a4800,   // Taken branch with mfc0 t2, COUNT in the slot.
                    0, 0,
                    0x03e00008, 0,
                ]);
                assert.equal(call(kernel, cached), 0);
                assert.equal(readCompare(), 0x80000000);
                const interval = () => {
                    run(entry);
                    assert.equal(state.getGPR(9) - state.getGPR(8), 2);
                    assert.equal(state.getGPR(10) - state.getGPR(9), 1);
                };
                interval();
                if (backend === 'wasm') { await state.icache.blocks!.flush(); interval(); }
                const first = call(kernel, raw);
                const next = second.call(kernel, raw);
                assert.ok(next >= first && next - first < 16);

                const measure = (ticks: number) => {
                    const start = call(kernel, raw);
                    clock.advanceMicroseconds(2000);
                    const elapsed = call(kernel, raw) - start;
                    assert.ok(elapsed >= ticks && elapsed < ticks + 8);
                };
                measure(222000);
                assert.equal(call('scePower', 0x843FBF43, 111), 0);
                call('scePower', 0xB1A52C83);
                const actualFrequency = state.fpr[0];
                assert.ok(actualFrequency > 110 && actualFrequency <= 111);
                measure(Math.floor(actualFrequency * 1000));

                setCount(0x7ffffff8);
                clock.advance(32);
                assert.equal(call(kernel, cached), 0x80000000);
                assert.equal(readCompare(), 0);
                const sampleBeforeWrap = call(kernel, 0x35634A64);
                assert.ok(sampleBeforeWrap > 0x80000000);
                assert.equal(state.V1, 0);
                assert.equal(call(kernel, cached), sampleBeforeWrap);

                setCount(0xfffffff8);
                clock.advance(32);
                assert.equal(call(kernel, cached), 0);
                assert.equal(readCompare(), 0x80000000);
                const sampleAfterWrap = call(kernel, wide);
                assert.ok(sampleAfterWrap < 32);
                assert.equal(state.V1, 1);
                clock.advance(64);
                assert.equal(call(kernel, cached), sampleAfterWrap);
                assert.ok(call(kernel, raw) > sampleAfterWrap);
            } finally {
                resumeScheduler();
                emulator.stop();
            }
        });

        it(`profiles a primary interrupt with guest hooks on ${backend}`, async () => {
            const emulator = new Emulator();
            emulator.cpuConfig.backend = backend;
            emulator.start();
            const {context} = emulator;
            const {interruptManager, threadManager} = context;
            const resumeScheduler = threadManager.pauseForSnapshot();
            try {
                const kernel = 'InterruptManagerForKernel', line = PspInterrupts.PSP_GPIO_INT;
                const thread = threadManager.create('Interrupt profiler', 0, 0x20);
                const {memory, state, call} = syscallFixture(backend === 'interpreter', context, thread.state);
                interruptManager.stateForInterrupt = () => state;
                const handler = 0x08830000, before = handler + 0x40, after = handler + 0x80;
                const data = handler + 0x100, info = data + 0x40, interruptedPc = handler + 0x200;
                const install = (address: number, words: number[]) => {
                    words.forEach((word, index) => memory.sw(address + index * 4, word));
                };
                install(before, [
                    0xaca40008, 0xaca6000c, 0xaca70010, // Save line, interrupted PC and handler address.
                    0x24090001, 0x03e00008, 0xaca90000, // Start the call-order marker with 1.
                ]);
                install(handler, [
                    0x8ca90000, 0x00094900, 0x35290002, 0xaca90000, // Append 2 to the marker.
                    0x8ca90004, 0x2529ffff, 0x1520fffe, 0,         // Loop the requested number of times.
                    0x03e00008, 0x2402002a,                         // Return 42.
                ]);
                install(after, [
                    0xaca70014, 0xaca80018,                         // Save the handler result and depth.
                    0x8ca90000, 0x00094900, 0x35290003,             // Append 3 to the marker.
                    0x03e00008, 0xaca90000,
                ]);
                memory.sw(info, 56);
                memory.sw(info + 28, 0xa5a5a5a5);
                const query = () => {
                    assert.equal(call(kernel, 0x68B5CA51, line, -1, info), 0);
                    assert.equal(memory.lwu(info + 28), 0xa5a5a5a5);
                    return memory.lwu(info + 24);
                };
                const deliver = (iterations: number, marker: number) => {
                    memory.sw(data, 0);
                    memory.sw(data + 4, iterations);
                    state.setPC(interruptedPc);
                    interruptManager.interrupt(line);
                    assert.equal(state.PC, interruptedPc);
                    assert.equal(memory.lwu(data), marker);
                };
                const register = () => {
                    assert.equal(call(kernel, 0x58DD8978, line, 0, handler, data, 0), 0);
                    assert.equal(call(kernel, 0x4D6E7305, line), 0);
                };
                assert.equal(call(kernel, 0xAB1FC793, 68, 1), SceKernelErrors.ERROR_KERNEL_ILLEGAL_INTRCODE);
                assert.equal(call(kernel, 0x07E138EE, 68), SceKernelErrors.ERROR_KERNEL_ILLEGAL_INTRCODE);
                assert.equal(call(kernel, 0x07E138EE, line), 0);
                assert.equal(call(kernel, 0xAB1FC793, line, 1), 0);
                register(); // Registration applies the default flag.
                call(kernel, 0x05E9D6C4, before, after);
                deliver(1, 0x123);
                assert.equal(query(), 0);
                assert.equal(memory.lwu(info + 40), 0xffffffff);
                assert.equal(memory.lwu(info + 44), 0xffffffff);

                call(kernel, 0x1373F20E);
                assert.equal(call(kernel, 0x43A7BBDC, line, 1), 0);
                deliver(1, 2);
                assert.equal(query(), 0);
                call(kernel, 0xA6978B70, before, after);
                if (backend === 'wasm') await state.icache.blocks!.flush();
                const sampled = call(kernel, 0xE6FB16E3);
                deliver(1, 0x123);
                deliver(60, 0x123);
                assert.equal(call(kernel, 0xE6FB16E3), sampled);
                assert.equal(memory.lwu(data + 8), line);
                assert.equal(memory.lwu(data + 12), interruptedPc);
                assert.equal(memory.lwu(data + 16), handler);
                assert.equal(memory.lwu(data + 20), 42);
                assert.equal(memory.lwu(data + 24), 1);
                assert.equal(query(), 2);
                const min = memory.lwu(info + 40), max = memory.lwu(info + 48);
                assert.ok(min > 0 && max > min);
                assert.equal(memory.lwu(info + 32), min + max);
                for (const offset of [36, 44, 52]) assert.equal(memory.lwu(info + offset), 0);

                assert.equal(call(kernel, 0xAB1FC793, line, 0), 0);
                assert.equal(call(kernel, 0x0B907DBC, 1), 0);
                deliver(1, 0x123);
                assert.equal(query(), 2);
                assert.equal(call(kernel, 0xF987B1F0, line), 0);
                register();
                deliver(1, 0x123);
                assert.equal(query(), 3);
                assert.equal(call(kernel, 0xA4C1C627, line), 0);
                assert.equal(query(), 0);
                assert.equal(memory.lwu(info + 32), 0);
                assert.equal(memory.lwu(info + 40), 0xffffffff);
                assert.equal(memory.lwu(info + 48), 0);
                deliver(1, 0x123);
                assert.equal(query(), 1);
                call(kernel, 0x8DC2BAEF);
                assert.equal(call(kernel, 0x6FCBA912, 0), 0);
                deliver(1, 2);
                assert.equal(query(), 1);
            } finally {
                resumeScheduler();
                emulator.stop();
            }
        });

        it(`monitors registered subinterrupts and counts only logged calls on ${backend}`, async () => {
            const emulator = new Emulator();
            emulator.cpuConfig.backend = backend;
            emulator.start();
            const {context} = emulator;
            const {interruptManager, threadManager} = context;
            const resumeScheduler = threadManager.pauseForSnapshot();
            try {
                const kernel = 'InterruptManagerForKernel', user = 'InterruptManager', line = PspInterrupts.PSP_VBLANK_INT;
                const thread = threadManager.create('Subinterrupt monitor', 0, 0x20);
                const {memory, state, modules, call} = syscallFixture(backend === 'interpreter', context, thread.state);
                interruptManager.stateForInterrupt = () => state;
                const handler = 0x08830000, before = handler + 0x40, after = handler + 0x80, outer = handler + 0xc0;
                const data = handler + 0x100, other = data + 0x80, info = data + 0x100;
                const kernelHandler = (handler + 0x300) | 0x80000000;
                const stack = 0x08834000, top = stack + 0x2000, word = stack - 4;
                const slot = 2, otherSlot = 3, firstArgument = 0x1234, thirdArgument = 0x5678;
                const install = (address: number, words: number[]) => {
                    words.forEach((value, index) => memory.sw(address + index * 4, value));
                };
                const invoke = (index = slot) => call(kernel, 0x0C5F7AE3, line, index, firstArgument, thirdArgument);
                const query = (index = slot) => {
                    assert.equal(call(kernel, 0x68B5CA51, line, index, info), 0);
                    for (const offset of [32, 36, 40, 44, 48, 52]) assert.equal(memory.lwu(info + offset), 0);
                    assert.equal(memory.lwu(info + 28), 0xa5a5a5a5);
                    return memory.lwu(info + 24);
                };
                const saveMonitorArgs = (offset: number) => [4, 5, 6, 7, 8, 9, 10]
                    .map((register, index) => 0xace00000 | register << 16 | (offset + index * 4)); // sw argument, offset(a3)
                install(before, [...saveMonitorArgs(0), 0x03e00008, 0]);
                install(after, [...saveMonitorArgs(48), 0x03e00008, 0]);
                install(handler, [0xaca40020, 0xaca60024, 0xacbd0028, 0x03e00008, 0x2402002a]); // Save a0, a2 and sp, return 42.
                const callSub = state.syscallManager.register(modules.getByName(kernel).getByNid(0x0C5F7AE3));
                const isInInterrupt = state.syscallManager.register(modules.getByName(kernel).getByNid(0xFE28C6D9));
                install(kernelHandler, [isInInterrupt << 6 | 0x0c, 0x03e00008, 0x2402002a]); // Continue past a guest import.
                install(outer, [0x24040000 | line, 0x24050000 | slot, 0x24060000 | firstArgument, 0x24070000 | thirdArgument,
                    callSub << 6 | 0x0c, 0x03e00008, 0]);
                const register = (index: number, argument: number, address = handler) =>
                    call(kernel, 0xFFA8B183, line, index, address, argument);
                const readHook = (address: number) => Array.from(memory.getPointerU32Array(address, 28)).join();
                const checkHooks = (a0: number, a2: number, depth: number) => {
                    assert.equal(readHook(data), [line, slot, a0, data, a2, handler, depth].join());
                    assert.equal(readHook(data + 48), [line, slot, a0, data, a2, 42, depth].join());
                    assert.equal(memory.lwu(data + 32), a0);
                    assert.equal(memory.lwu(data + 36), a2);
                };
                memory.sw(info, 56);
                memory.sw(info + 28, 0xa5a5a5a5);
                memory.sw(word, 0xfacefeed);
                assert.equal(call(user, 0xEEE43F47, stack, 0x2000, word), 0);
                assert.equal(call(kernel, 0xAB1FC793, line, 1), 0);
                assert.equal(register(slot, data), 0);
                assert.equal(call(kernel, 0x43A7BBDC, line, 0), 0);
                assert.equal(register(otherSlot, other), 0);
                assert.equal(invoke(), 42);
                assert.equal(query(), 0);
                assert.equal(memory.lwu(data), 0);

                call(kernel, 0xDBD52A5D, 0, after);
                assert.equal(invoke(), 42);
                assert.equal(memory.lwu(data + 48), line);
                assert.equal(memory.lwu(data), 0);
                assert.equal(query(), 0);
                call(kernel, 0x19596CD3);
                call(kernel, 0x7A05D976, before, after);
                if (backend === 'wasm') await state.icache.blocks!.flush();
                assert.equal(invoke(), 42);
                checkHooks(firstArgument, thirdArgument, 0);
                assert.equal(memory.lwu(data + 40), top - 32);
                assert.equal(query(), 1);
                assert.equal(invoke(otherSlot), 42);
                assert.equal(memory.lwu(other), line);
                assert.equal(query(otherSlot), 0);

                assert.equal(call(kernel, 0xFB8E22EC, line, slot), 0);
                state.setGPR(6, thirdArgument);
                interruptManager.interrupt(line);
                checkHooks(slot, thirdArgument, 0);
                assert.equal(query(), 2);
                assert.equal(call(kernel, 0xAF799F96, 0, 0, 0, 0, outer, top), 42);
                checkHooks(firstArgument, thirdArgument, 1);
                assert.equal(memory.lwu(data + 40), top - 64);
                assert.equal(memory.lwu(word), 0xfacefeed);
                assert.equal(query(), 3);

                assert.equal(call(kernel, 0xA4C1C627, line), 0);
                assert.equal(call(kernel, 0xD61E6961, line, otherSlot), 0);
                assert.equal(call(kernel, 0xD61E6961, line, slot), 0);
                assert.equal(query(), 3);
                assert.equal(register(slot, data, kernelHandler >>> 0), 0);
                assert.equal(invoke(), 42);
                assert.equal(memory.lwu(data + 20), kernelHandler >>> 0);
                assert.equal(query(), 3);
                call(kernel, 0x7EF7500F);
                memory.sw(data, 0);
                memory.sw(data + 48, 0);
                assert.equal(invoke(), 42);
                assert.equal(memory.lwu(data), 0);
                assert.equal(memory.lwu(data + 48), 0);
                assert.equal(query(), 3);
            } finally {
                resumeScheduler();
                emulator.stop();
            }
        });

        it(`suspends and resumes subinterrupts with saved state and driver callbacks on ${backend}`, () => {
            const emulator = new Emulator();
            emulator.cpuConfig.backend = backend;
            emulator.start();
            const {context} = emulator;
            const {interruptManager, threadManager} = context;
            const resumeScheduler = threadManager.pauseForSnapshot();
            try {
                const kernel = 'InterruptManagerForKernel', user = 'InterruptManager';
                const thread = threadManager.create('Suspend subinterrupt', 0, 0x20);
                const {memory, state, modules, call} = syscallFixture(backend === 'interpreter', context, thread.state);
                interruptManager.stateForInterrupt = () => state;
                const vblank = PspInterrupts.PSP_VBLANK_INT, gpio = PspInterrupts.PSP_GPIO_INT;
                const suspend = 0x5CB5A78B, resume = 0x7860E0DC;
                const kernelSuspend = 0xC495F536, kernelResume = 0x2980AE03;
                const code = 0x08830000, flags = code + 0x100, marker = flags + 16, options = flags + 64;
                const driver = flags + 0x60, driverState = 0x08830300, primary = code + 0x20;
                const before = code + 0x40, after = code + 0xc0;
                const install = (address: number, words: number[]) => {
                    words.forEach((value, index) => memory.sw(address + index * 4, value));
                };
                install(code, [0x8ca80000, 0x25080001, 0x03e00008, 0xaca80000]); // Increment the guest counter.
                assert.equal(call(user, suspend, 68, 0, flags), SceKernelErrors.ERROR_KERNEL_ILLEGAL_INTRCODE);
                assert.equal(call(user, suspend, vblank, 16, flags), SceKernelErrors.ERROR_KERNEL_ILLEGAL_INTRCODE);
                assert.equal(call(user, suspend, vblank, 1, flags + 1), SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR);
                assert.equal(call(user, suspend, vblank, 1, flags | 0x80000000), SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR);
                assert.equal(call(user, suspend, vblank, 1, flags), 0);
                assert.equal(memory.lwu(flags), 0);
                assert.equal(call(user, 0xCA04A2B9, vblank, 1, code, marker), 0);
                assert.equal(call(user, resume, vblank, 1, 1), 0);
                interruptManager.interrupt(vblank);
                assert.equal(memory.lwu(marker), 1);
                assert.equal(call(user, suspend, vblank, 1, flags), 0);
                assert.equal(memory.lwu(flags), 1);
                assert.equal(call(kernel, suspend, vblank, 1, flags + 4), 0);
                assert.equal(memory.lwu(flags + 4), 0);
                assert.equal(call(kernel, resume, vblank, 1, memory.lwu(flags + 4)), 0);
                interruptManager.interrupt(vblank);
                assert.equal(memory.lwu(marker), 1);
                assert.equal(call(user, resume, vblank, 1, memory.lwu(flags)), 0);
                interruptManager.interrupt(vblank);
                assert.equal(memory.lwu(marker), 2);

                const cpuSuspend = state.syscallManager.register(modules.getByName(kernel).getByNid(0x092968F4));
                install(primary, [0x03e00008, 0]);
                install(before, [
                    0x3c080883, 0x35080300, 0xad040000, 0xad050004, 0xad1c0008, // Save line, slot and GP.
                    0xad060014,                                                 // Save the output pointer as received by the driver.
                    0x27bdfff0, 0xafb00000, 0xafb10004, 0x00c08021, 0x01008821,  // Preserve pointers across the nested syscall.
                    cpuSuspend << 6 | 0x0c, 0xae22000c,                          // Record CPU interrupt flags during the callback.
                    0x24094141, 0xae090000,                                      // Write the driver token.
                    0x8fb00000, 0x8fb10004, 0x27bd0010, 0x03e00008, 0x24020009,
                ]);
                install(after, [
                    0x3c080883, 0x35080300, 0xad060010,                          // Save the supplied driver token.
                    0x03e00008, 0x2402fff9,                                     // Return -7.
                ]);
                memory.sw(options, 12);
                memory.sw(options + 4, 4);
                memory.sw(options + 8, driver);
                memory.sw(driver + 32, before);
                memory.sw(driver + 36, after);
                state.GP = 0x1234;
                assert.equal(call(kernel, 0x58DD8978, gpio, 0, primary, 0, options), 0);
                state.GP = 0xbeef;
                assert.equal(call(kernel, kernelSuspend, gpio, 4, flags), SceKernelErrors.ERROR_KERNEL_ILLEGAL_INTRCODE);
                assert.equal(memory.lwu(flags), 1);
                assert.equal(call(kernel, kernelSuspend, gpio, 3, flags | 0x80000000), 9);
                assert.equal(memory.lwu(driverState + 20), (flags | 0x80000000) >>> 0);
                assert.equal(memory.lwu(flags | 0x80000000), 0x4141);
                assert.equal(memory.lwu(driverState), gpio);
                assert.equal(memory.lwu(driverState + 4), 3);
                assert.equal(memory.lwu(driverState + 8), 0x1234);
                assert.equal(memory.lwu(driverState + 12), 0);
                assert.equal(state.GP, 0xbeef);
                assert.ok(interruptManager.enabled);
                assert.equal(call(kernel, 0x092968F4), 1);
                assert.equal(call(kernel, kernelResume, gpio, 3, memory.lwu(flags | 0x80000000)), (-7 >>> 0));
                assert.equal(memory.lwu(driverState + 16), 0x4141);
                assert.ok(!interruptManager.enabled);
                call(kernel, 0x5F10D406, 1);
                assert.ok(interruptManager.enabled);
                memory.sw(driver + 32, 0);
                assert.equal(call(kernel, kernelSuspend, gpio, 3, flags), SceKernelErrors.ERROR_KERNEL_NOTFOUND_HANDLER);
                assert.equal(memory.lwu(flags), 0);
            } finally {
                resumeScheduler();
                emulator.stop();
            }
        });

        it(`delegates subinterrupt lifecycle and occurrence to the guest driver on ${backend}`, () => {
            const emulator = new Emulator();
            emulator.cpuConfig.backend = backend;
            emulator.start();
            const {context} = emulator;
            const {interruptManager, threadManager} = context;
            const resumeScheduler = threadManager.pauseForSnapshot();
            try {
                const kernel = 'InterruptManagerForKernel', user = 'InterruptManager';
                const thread = threadManager.create('Subinterrupt driver', 0, 0x20);
                const {memory, state, modules, call} = syscallFixture(backend === 'interpreter', context, thread.state);
                const line = PspInterrupts.PSP_WLAN_INT, slot = 3;
                const primary = 0x88830000, sub = 0x08830010, options = 0x08830100, table = options + 0x20;
                const info = options + 0x80, argument = options + 0xc0, data = 0x08832000;
                const query = state.syscallManager.register(modules.getByName(kernel).getByNid(0x68B5CA51)) << 6 | 0x0c;
                const suspendCpu = state.syscallManager.register(modules.getByName(kernel).getByNid(0x092968F4)) << 6 | 0x0c;
                const install = (address: number, words: number[]) => {
                    words.forEach((value, index) => memory.sw(address + index * 4, value));
                };
                const driver = (offset: number, observeHandler = false) => {
                    const record = data + offset * 16;
                    const entry = primary + 0x400 + offset * 0x20;
                    memory.sw(table + offset, entry);
                    install(entry, [
                        0x27bdfff0, 0xafb00000,                                      // Save s0 in the caller's stack.
                        0x3c100883, 0x36100000 | (record & 0xffff),
                        0xae040000, 0xae050004, 0xae060008, 0xae07000c, 0xae1c0010,  // Save args and GP.
                        0x8e080020, 0x25080001, 0xae080020,                          // Increment the callback count.
                        ...(observeHandler ? [
                            0x3c060883, 0x34c60000 | (info & 0xffff), query,
                            0x3c080883, 0x35080000 | (info & 0xffff), 0x8d080004, 0xae080014,
                        ] : []),
                        suspendCpu, 0xae020018,                                     // Record the CPU mask.
                        0x8e02001c, 0x8fb00000, 0x03e00008, 0x27bd0010,
                    ]);
                    return record;
                };
                const beforeReg = driver(8, true), afterReg = driver(12, true);
                const beforeRel = driver(16, true), afterRel = driver(20, true);
                const enable = driver(24), disable = driver(28), occurred = driver(40);
                install(primary, [0x03e00008, 0]);
                install(sub, [0x03e00008, 0x2402002a]);
                memory.sw(options, 12);
                memory.sw(options + 4, 5);
                memory.sw(options + 8, table);
                memory.sw(table, 44);
                memory.sw(info, 56);
                state.GP = 0x1234;
                assert.equal(call(kernel, 0x58DD8978, line, 0, primary, 0, options), 0);
                state.GP = 0x5678;
                const register = (callback = sub) => call(kernel, 0xFFA8B183, line, slot, callback, argument);
                const release = () => call(kernel, 0xD61E6961, line, slot);
                const queryHandler = () => {
                    assert.equal(call(kernel, 0x68B5CA51, line, slot, info), 0);
                    return memory.lwu(info + 4);
                };
                const result = (record: number, value: number) => memory.sw(record + 28, value);
                const count = (record: number) => memory.lwu(record + 32);
                result(beforeReg, -11);
                assert.equal(register(), -11 >>> 0);
                assert.equal(count(afterReg), 0);
                assert.equal(queryHandler(), 0);
                result(beforeReg, 0);
                result(afterReg, -12);
                assert.equal(register(), -12 >>> 0);
                assert.equal(memory.lwu(beforeReg + 20), 0);
                assert.equal(memory.lwu(afterReg + 20), sub);
                assert.equal(queryHandler(), 0);
                result(afterReg, 0);
                assert.equal(register(), 0);
                assert.equal(queryHandler(), sub);
                assert.equal(register(), SceKernelErrors.ERROR_KERNEL_FOUND_HANDLER);
                assert.equal(count(beforeReg), 3);
                assert.equal(memory.lwu(afterReg), line);
                assert.equal(memory.lwu(afterReg + 4), slot);
                assert.equal(memory.lwu(afterReg + 8), sub);
                assert.equal(memory.lwu(afterReg + 12), argument);
                assert.equal(memory.lwu(afterReg + 16), 0x1234);
                assert.equal(memory.lwu(afterReg + 24), 0);
                assert.equal(state.GP, 0x5678);
                assert.ok(interruptManager.enabled);

                assert.equal(call(kernel, 0x4D6E7305, line), 0);
                const enableEntry = memory.lwu(table + 24);
                memory.sw(table + 24, 0);
                assert.equal(call(kernel, 0xFB8E22EC, line, slot), SceKernelErrors.ERROR_KERNEL_NOTFOUND_HANDLER);
                memory.sw(table + 24, enableEntry);
                result(enable, -13);
                assert.equal(call(kernel, 0xFB8E22EC, line, slot), -13 >>> 0);
                queryHandler();
                assert.equal(memory.lhu(info + 22), 0);
                result(enable, 0);
                assert.equal(call(kernel, 0xFB8E22EC, line, slot), 0);
                queryHandler();
                assert.equal(memory.lhu(info + 22), 1);
                assert.equal(call(kernel, 0x4023E1A7, line, slot), 0);
                queryHandler();
                assert.equal(memory.lhu(info + 22), 0);
                assert.equal(count(disable), 1);

                result(beforeRel, -14);
                assert.equal(release(), -14 >>> 0);
                assert.equal(count(afterRel), 0);
                assert.equal(queryHandler(), sub);
                result(beforeRel, 0);
                result(afterRel, -15);
                assert.equal(release(), -15 >>> 0);
                assert.equal(memory.lwu(beforeRel + 20), sub);
                assert.equal(memory.lwu(afterRel + 20), 0);
                assert.equal(queryHandler(), sub);
                assert.equal(call(kernel, 0x0C5F7AE3, line, slot, 1, 2), 42);
                result(afterRel, 0);
                assert.equal(release(), 0);
                assert.equal(queryHandler(), 0);
                assert.equal(release(), SceKernelErrors.ERROR_KERNEL_NOTFOUND_HANDLER);

                assert.equal(call(kernel, 0x4351DD4E, line, slot), 0);
                result(occurred, 1);
                assert.equal(call(kernel, 0x092968F4), 1);
                assert.equal(call(kernel, 0xFC4374B8, line, slot), 1);
                assert.equal(memory.lwu(occurred + 24), 0);
                assert.ok(!interruptManager.enabled);
                call(kernel, 0x5F10D406, 1);
                assert.equal(call(user, 0xFC4374B8, line, slot), SceKernelErrors.ERROR_KERNEL_ILLEGAL_INTRCODE);
                assert.equal(call(kernel, 0xA1B88367, line, 5, 1), SceKernelErrors.ERROR_KERNEL_ILLEGAL_INTRCODE);
                assert.equal(call(kernel, 0xA1B88367, line, slot, 1), 0);
                assert.equal(call(user, 0xFC4374B8, line, slot), 1);
                assert.equal(call(user, 0xCA04A2B9, line, slot, sub, argument), SceKernelErrors.ERROR_KERNEL_ILLEGAL_INTRCODE);
                assert.equal(call(user, 0xEEE43F47, 0x08838000, 0x2000, 0), 0);
                assert.equal(call(user, 0xCA04A2B9, line, slot, primary, argument), SceKernelErrors.ERROR_KERNEL_ILLEGAL_INTRCODE);
                assert.equal(call(user, 0xCA04A2B9, line, slot, sub, argument), 0);
                assert.equal(call(user, 0xFB8E22EC, line, slot), 0);
                assert.equal(call(user, 0xD61E6961, line, slot), 0);
                assert.equal(call(kernel, 0x15894D0B, line, 4, 1), 0);
                assert.equal(call(kernel, 0xA1B88367, line, slot, 0), 0);
                assert.equal(call(user, 0xFC4374B8, line, slot), SceKernelErrors.ERROR_KERNEL_ILLEGAL_INTRCODE);
                assert.equal(call(user, 0xFC4374B8, line, 4), 1);
                assert.equal(memory.lwu(occurred + 4), 4);
                memory.sw(table + 40, 0);
                assert.equal(call(kernel, 0x4351DD4E, line, slot), SceKernelErrors.ERROR_KERNEL_NOTFOUND_HANDLER);
                memory.sw(table + 40, primary + 1);
                assert.equal(call(kernel, 0x4351DD4E, line, slot), SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR);
                assert.equal(register(), 0);
                assert.equal(call(kernel, 0xF987B1F0, line), 0);
                assert.equal(call(kernel, 0x0C5F7AE3, line, slot, 1, 2), SceKernelErrors.ERROR_KERNEL_NOTFOUND_HANDLER);
                assert.equal(call(kernel, 0x58DD8978, line, 0, primary, 0, options), 0);
                assert.equal(call(user, 0xFC4374B8, line, 4), SceKernelErrors.ERROR_KERNEL_ILLEGAL_INTRCODE);
                assert.equal(register(), 0);
                assert.ok(interruptManager.enabled);
            } finally {
                resumeScheduler();
                emulator.stop();
            }
        });

        it(`reports the registered interrupt handler record on ${backend}`, () => {
            const emulator = new Emulator();
            emulator.cpuConfig.backend = backend;
            emulator.start();
            try {
                const kernel = 'InterruptManagerForKernel', user = 'InterruptManager';
                const thread = emulator.context.threadManager.create('Interrupt record', 0, 0x20);
                const {memory, state, call} = syscallFixture(backend === 'interpreter', emulator.context, thread.state);
                const address = 0x08830000, info = address + 0x40, options = info + 0x40;
                const subArgument = options + 16;
                const line = PspInterrupts.PSP_GPIO_INT;
                const query = (index = -1, pointer = info) => call(kernel, 0x68B5CA51, line, index, pointer);
                memory.sw(info, 56);
                memory.memset(info + 4, 0xa5, 53);
                assert.equal(call(user, 0xD2E8363F, line, 0, info), SceKernelErrors.ERROR_ERROR);
                assert.equal(memory.lwu(info + 4), 0xa5a5a5a5);
                assert.equal(call('LoadCoreForKernel', 0x1915737F), 0);
                assert.equal(query(), SceKernelErrors.ERROR_KERNEL_NOTFOUND_HANDLER);
                memory.sw(options, 12);
                memory.sw(options + 4, 8);
                state.GP = 0x1234;
                assert.equal(call(kernel, 0x58DD8978, line, 1, address, 0x3456, options), 0);
                memory.sw(address + 0x10, 0xacbc0000); // sw $gp, 0($a1)
                memory.sw(address + 0x14, 0x03e00008); // jr $ra
                state.GP = 0x5678;
                assert.equal(call(kernel, 0xFFA8B183, line, 3, address + 0x10, subArgument), 0);
                state.GP = 0x9999;
                assert.equal(query(), 0);
                assert.equal(memory.lwu(info), 56);
                assert.equal(memory.lwu(info + 4), address + 2);
                assert.equal(memory.lwu(info + 8), 0x3456);
                assert.equal(memory.lwu(info + 12), 0x1234);
                assert.equal(memory.lhu(info + 16), line);
                assert.equal(memory.lhu(info + 18), 8);
                assert.equal(memory.lhu(info + 22), 0);
                assert.equal(memory.lwu(info + 28), 0xa5a5a5a5);
                assert.equal(memory.lbu(info + 56), 0xa5);
                assert.equal(call(kernel, 0x4D6E7305, line), 0);
                assert.equal(call(kernel, 0xFB8E22EC, line, 3), 0);
                assert.equal(query(3), 0);
                assert.equal(memory.lwu(info + 4), address + 0x10);
                assert.equal(memory.lwu(info + 8), subArgument);
                assert.equal(memory.lwu(info + 12), 0x5678);
                assert.equal(memory.lhu(info + 18), 0);
                assert.equal(memory.lhu(info + 22), 1);
                call(kernel, 0x0C5F7AE3, line, 3, 0, 0);
                assert.equal(memory.lwu(subArgument), 0x5678);
                assert.equal(query(8), SceKernelErrors.ERROR_KERNEL_ILLEGAL_INTRCODE);
                assert.equal(query(3, info + 1), SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR);
                memory.sw(info, 40);
                assert.equal(query(3), 0x8002006b);
                assert.equal(memory.lwu(info + 4), address + 0x10);
                memory.sw(info, 56);
                assert.equal(call(kernel, 0xD61E6961, line, 3), 0);
                assert.equal(query(3), 0);
                assert.equal(memory.lwu(info + 4), 0);
                assert.equal(memory.lhu(info + 22), 0);
                assert.equal(call(kernel, 0xF987B1F0, line), 0);
                assert.equal(query(), SceKernelErrors.ERROR_KERNEL_NOTFOUND_HANDLER);
            } finally {
                emulator.stop();
            }
        });

        it(`uses the registered user stack for interrupt handlers on ${backend}`, () => {
            const emulator = new Emulator();
            emulator.cpuConfig.backend = backend;
            emulator.start();
            try {
                const kernel = 'InterruptManagerForKernel', user = 'InterruptManager';
                const {interruptManager, threadManager} = emulator.context;
                const thread = threadManager.create('User interrupt stack', 0, 0x20);
                const {memory, state, modules, call} = syscallFixture(backend === 'interpreter', emulator.context, thread.state);
                const register = (address: number, size: number, word: number) => call(user, 0xEEE43F47, address, size, word);
                const getStack = () => call(kernel, 0xCD36EB65);
                const callback = 0x08830000, record = callback + 0x100, word = record + 0x1c;
                const stack = 0x08840000, top = stack + 0x2000, callerSp = state.SP;
                const originalWord = 0x1234abcd;
                assert.equal(getStack(), 0);
                assert.equal(register(stack, 0x1000, word), SceKernelErrors.ERROR_INVALID_SIZE);
                assert.equal(register(stack | 0x80000000, 0x2000, word), 0x8002006c);
                assert.equal(register(stack, 0x2000, word | 0x80000000), 0x8002006c);
                assert.equal(register(stack, 0x2000, word), 0);
                assert.equal(getStack(), top);
                assert.equal(register(stack + 0x2000, 0x2000, 0), 0x8002006d);
                assert.equal(register(stack, 0x1000, 0), SceKernelErrors.ERROR_INVALID_SIZE);
                memory.sw(word, originalWord);

                const getStackFunction = modules.getByName(kernel).getByNid(0xCD36EB65)!;
                const getStackSyscall = (state.syscallManager.register(getStackFunction) << 6) | 0x0c;
                const getStackStub = callback + 0x80;
                memory.sw(getStackStub, 0x03e00008); // jr $ra
                memory.sw(getStackStub + 4, getStackSyscall);
                [
                    0xacbd0000, // sw $sp, 0($a1)
                    0x8ca80018, // lw $t0, 24($a1)
                    0x8d090000, // lw $t1, 0($t0)
                    0xaca90004, // sw $t1, 4($a1)
                    0xaca40008, // sw $a0, 8($a1)
                    0xaca6000c, // sw $a2, 12($a1)
                    0xaca70010, // sw $a3, 16($a1)
                    0x00a08021, // move $s0, $a1
                    0x03e08821, // move $s1, $ra
                    0x0c000000 | (getStackStub >>> 2), // jal getStackStub
                    0,
                    0xae020014, // sw $v0, 20($s0)
                    0x02200008, // jr $s1
                    0x2402002a, // addiu $v0, $zero, 42
                ].forEach((instruction, index) => memory.sw(callback + index * 4, instruction));
                memory.sw(record + 24, word);

                const verifyCallback = (stackPointer: number, first: number, third?: number, fourth?: number) => {
                    assert.equal(memory.lwu(record), stackPointer);
                    assert.equal(memory.lwu(record + 4), 0);
                    assert.equal(memory.lwu(record + 8), first);
                    if (third !== undefined) assert.equal(memory.lwu(record + 12), third);
                    if (fourth !== undefined) assert.equal(memory.lwu(record + 16), fourth);
                    assert.equal(memory.lwu(record + 20), stackPointer);
                    assert.equal(memory.lwu(word), originalWord);
                    assert.equal(state.SP, callerSp);
                    assert.equal(getStack(), top);
                };
                assert.equal(call(kernel, 0xAF799F96, 7, record, 9, 10, callback, top - 64), 42);
                verifyCallback(top - 96, 7, 9, 10);
                assert.equal(call(kernel, 0xAF799F96, 7, record, 9, 10, callback, stack + 640), SceKernelErrors.ERROR_KERNEL_INVALID_STACK_ADDRESS);
                const line = PspInterrupts.PSP_VBLANK_INT;
                assert.equal(call(user, 0xCA04A2B9, line, 1, callback, record), 0);
                assert.equal(call(user, 0xFB8E22EC, line, 1), 0);
                interruptManager.interrupt(line);
                verifyCallback(top - 32, 1);
                assert.equal(call(kernel, 0x0C5F7AE3, line, 1, 17, 19), 42);
                verifyCallback(top - 32, 17, 19, 0);

                const kernelCallback = (callback + 0x40) | 0x80000000;
                [
                    0xacbd0000, // sw $sp, 0($a1)
                    0x8ca80018, // lw $t0, 24($a1)
                    0x8d090000, // lw $t1, 0($t0)
                    0xaca90004, // sw $t1, 4($a1)
                    0x03e00008, // jr $ra
                    0x2402002a, // addiu $v0, $zero, 42
                ].forEach((instruction, index) => memory.sw(kernelCallback + index * 4, instruction));
                assert.equal(call(kernel, 0xFFA8B183, line, 2, kernelCallback, record), 0);
                assert.equal(call(kernel, 0x0C5F7AE3, line, 2, 27, 29), 42);
                assert.equal(memory.lwu(record), callerSp);
                assert.equal(memory.lwu(record + 4), originalWord);
            } finally {
                emulator.stop();
            }
        });

        it(`returns from timer handlers with the guest result on ${backend}`, () => {
            const emulator = new Emulator();
            emulator.cpuConfig.backend = backend;
            emulator.start();
            try {
                const library = 'ThreadManForUser';
                const {interruptManager, threadManager} = emulator.context;
                const thread = threadManager.create('Timer return', 0, 0x20);
                const {memory, state, modules, call} = syscallFixture(backend === 'interpreter', emulator.context, thread.state);
                const native = modules.getByName(library).getByNid(0x0E927AED);
                assert.ok(native);
                const syscall = (state.syscallManager.register(native!) << 6) | 0x0c;
                const alarmHandler = 0x08830000, timerHandler = alarmHandler + 0x40;
                const results = alarmHandler + 0x100;
                const schedule = results + 0x20, name = results + 0x30, status = results + 0x40;
                const install = (address: number, common: number) => {
                    [
                        0x00008021 | (common << 21), // move $s0, common
                        0x8e080000, // lw $t0, 0($s0)
                        0x25080001, // addiu $t0, $t0, 1
                        0xae080000, // sw $t0, 0($s0)
                        0x8e020004, // lw $v0, 4($s0)
                        syscall,
                        0xae020008, // sw $v0, 8($s0)
                        0x03e00008, // jr $ra
                        0,
                    ].forEach((word, index) => memory.sw(address + index * 4, word));
                };
                const advance = (microseconds: number) => {
                    threadManager.clock.advanceMicroseconds(microseconds);
                    while (threadManager.clock.runDue()) { }
                };
                install(alarmHandler, 4);
                install(timerHandler, 7);
                memory.sw(results + 4, 4000);
                memory.sw(results + 8, 0x1234);
                const alarm = call(library, 0x6652B8CA, 1000, alarmHandler, results);
                assert.ok(alarm > 0);
                advance(1500);
                assert.equal(memory.lwu(results), 1);
                assert.equal(memory.lwu(results + 8), 0x1234);
                memory.sw(results + 4, 0);
                advance(5000);
                assert.equal(memory.lwu(results), 2);
                assert.equal(memory.lwu(results + 8), 0x1234);
                assert.equal(call(library, 0x7E65B999, alarm), SceKernelErrors.ERROR_KERNEL_NOT_FOUND_ALARM);

                memory.sw(results, 0);
                memory.sw(results + 4, 4000);
                memory.sw(schedule, 1000);
                memory.getPointerStream(name, 16)!.writeStringz('Timer return');
                const timer = call(library, 0x20FFF560, name, 0);
                assert.ok(timer > 0);
                assert.equal(call(library, 0xD8B299AE, timer, schedule, timerHandler, results), 0);
                assert.equal(call(library, 0xC68D9437, timer), 0);
                advance(1500);
                assert.equal(memory.lwu(results), 1);
                assert.equal(memory.lwu(results + 8), 0x1234);
                memory.sw(results + 4, 0);
                advance(5000);
                assert.equal(memory.lwu(results), 2);
                assert.equal(memory.lwu(results + 8), 0x1234);
                memory.sw(status, 72);
                assert.equal(call(library, 0x5F32BEAA, timer, status), 0);
                assert.equal(memory.lwu(status + 64), 0);
                advance(8000);
                assert.equal(memory.lwu(results), 2);

                const line = PspInterrupts.PSP_SYSTIMER0_INT;
                const subinterrupt = interruptManager.get(line).get(0);
                subinterrupt.address = alarmHandler;
                subinterrupt.firstArgument = results;
                subinterrupt.enabled = true;
                memory.sw(results + 4, 0x5678);
                interruptManager.interrupt(line);
                assert.equal(memory.lwu(results), 3);
                assert.equal(memory.lwu(results + 8), 0x5678);
                state.V0 = 0x9abc;
                assert.equal(call(library, 0x0E927AED), 0x9abc);
            } finally {
                emulator.stop();
            }
        });
    }

    for (const interpreted of [false, true]) {
        const backend = interpreted ? 'interpreter' : 'JavaScript JIT';
        const kernel = 'InterruptManagerForKernel';

        it(`registers, delivers and releases a kernel subinterrupt on the ${backend}`, () => {
            const emulator = new Emulator();
            emulator.interpreted = interpreted;
            emulator.start();
            try {
                const {interruptManager, threadManager} = emulator.context;
                const thread = threadManager.create('Kernel subinterrupt', 0, 0x20, 0x1000);
                const {memory, call} = syscallFixture(interpreted, emulator.context, thread.state);
                const address = 0x08830000, result = address + 32;
                memory.sw(address, 0x3c080883); // lui $t0, 0x0883
                memory.sw(address + 4, 0xad050020); // sw $a1, 32($t0)
                memory.sw(address + 8, 0xad040024); // sw $a0, 36($t0)
                memory.sw(address + 12, 0x03e00008); // jr $ra
                memory.sw(address + 16, 0x00c01021); // move $v0, $a2
                const interrupt = PspInterrupts.PSP_GPIO_INT;
                assert.equal(call('InterruptManager', 0xCA04A2B9, interrupt, 1, address, 0xABCD), SceKernelErrors.ERROR_KERNEL_ILLEGAL_INTRCODE);
                assert.equal(call(kernel, 0xFFA8B183, interrupt, 1, address, 0xABCD), 0);
                assert.equal(call(kernel, 0xCA04A2B9, interrupt, 1, address, 0xABCD), SceKernelErrors.ERROR_KERNEL_FOUND_HANDLER);
                assert.equal(call(kernel, 0xFB8E22EC, interrupt, 1), 0);
                interruptManager.interrupt(interrupt);
                assert.equal(memory.lwu(result), 0xABCD);
                memory.sw(result, 0);
                assert.equal(call(kernel, 0x4023E1A7, interrupt, 1), 0);
                interruptManager.interrupt(interrupt);
                assert.equal(memory.lwu(result), 0);
                assert.equal(call(kernel, 0x0C5F7AE3, interrupt, 1, 47, 123), 123);
                assert.equal(memory.lwu(result), 0xABCD);
                assert.equal(memory.lwu(result + 4), 47);
                assert.equal(call(kernel, 0xCDC86B64, interrupt, 1, 50, 124), 124);
                assert.equal(call(kernel, 0xD61E6961, interrupt, 1), 0);
                assert.equal(call(kernel, 0xD61E6961, interrupt, 1), SceKernelErrors.ERROR_KERNEL_NOTFOUND_HANDLER);
                assert.equal(call(kernel, 0x0C5F7AE3, interrupt, 1, 47, 123), SceKernelErrors.ERROR_KERNEL_NOTFOUND_HANDLER);
                assert.equal(call(kernel, 0x092968F4), 1);
                assert.equal(interruptManager.enabled, false);
                call(kernel, 0x02314986);
                assert.equal(interruptManager.enabled, true);
            } finally {
                emulator.stop();
            }
        });

        it(`queries linked HLE syscall stubs and the guest return address on the ${backend}`, () => {
            const {memory, state, modules, call} = syscallFixture(interpreted);
            const address = 0x08830000;
            const native = modules.getByName('sceUtility').getByNid(0x5EEE6548)!;
            const syscall = state.syscallManager.register(native);
            const stubs = memory.getPointerStream(address, 16)!;
            stubs.writeUInt32(0x03e00008).writeUInt32((syscall << 6) | 0x0c);
            stubs.writeUInt32(0x03e00008).writeUInt32((0xff << 6) | 0x0c);
            assert.equal(call(kernel, 0x8B61808B, address), syscall);
            assert.equal(call(kernel, 0xF153B371, address | 0x40000000), syscall);
            assert.equal(call(kernel, 0x8B61808B, address + 8), 0xFFFFFFFF);
            assert.equal(call(kernel, 0x8B61808B, 0), 0xFFFFFFFF);
            assert.equal(call(kernel, 0xA0F88036), CpuSpecialAddresses.EXIT_INTERRUPT);
            const user = modules.getByName('InterruptManager');
            assert.ok(user.getByNid(0xFFA8B183)?.unimplemented);
            assert.ok(user.getByNid(0x8B61808B)?.unimplemented);
            assert.ok(!user.getByNid(0xAF799F96));
            assert.ok(!user.getByNid(0xCD36EB65));
            assert.ok(!modules.getByName(kernel).getByNid(0xE526B767));
        });
    }
});
