import {CpuSpecialAddresses} from '../../src/core/cpu/cpu_core';
import {CpuExecutor} from '../../src/core/cpu/cpu_executor';
import {PspInterrupts} from '../../src/core/interrupt';
import {Emulator} from '../../src/emu/emulator';
import {SceKernelErrors} from '../../src/hle/SceKernelErrors';
import {assert, describe, it} from '../@microtest';
import {syscallFixture} from './syscallFixture';

describe('Kernel interrupt imports', () => {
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
            assert.ok(!user.getByNid(0xFFA8B183));
            assert.ok(!user.getByNid(0x8B61808B));
            assert.ok(!user.getByNid(0xAF799F96));
            assert.ok(!user.getByNid(0xCD36EB65));
            assert.ok(!modules.getByName(kernel).getByNid(0xE526B767));
        });
    }
});
