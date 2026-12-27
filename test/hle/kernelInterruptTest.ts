import {CpuSpecialAddresses} from '../../src/core/cpu/cpu_core';
import {PspInterrupts} from '../../src/core/interrupt';
import {Emulator} from '../../src/emu/emulator';
import {SceKernelErrors} from '../../src/hle/SceKernelErrors';
import {assert, describe, it} from '../@microtest';
import {syscallFixture} from './syscallFixture';

describe('Kernel interrupt imports', () => {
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
