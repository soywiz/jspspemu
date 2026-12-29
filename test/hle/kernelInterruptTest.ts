import {CpuSpecialAddresses} from '../../src/core/cpu/cpu_core';
import {PspInterrupts} from '../../src/core/interrupt';
import {Emulator} from '../../src/emu/emulator';
import {SceKernelErrors} from '../../src/hle/SceKernelErrors';
import {assert, describe, it} from '../@microtest';
import {syscallFixture} from './syscallFixture';

describe('Kernel interrupt imports', () => {
    for (const backend of ['javascript', 'interpreter', 'wasm'] as const) {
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
            assert.ok(!modules.getByName(kernel).getByNid(0xAF799F96));
            assert.ok(!modules.getByName(kernel).getByNid(0xE526B767));
        });
    }
});
