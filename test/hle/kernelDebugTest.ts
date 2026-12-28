import {MipsAssembler} from '../../src/core/cpu/cpu_assembler';
import {Emulator} from '../../src/emu/emulator';
import {PspThreadAttributes} from '../../src/hle/manager/thread';
import {SceKernelErrors} from '../../src/hle/SceKernelErrors';
import {assert, describe, it} from '../@microtest';
import {syscallFixture} from './syscallFixture';

describe('PSP kernel debug exports', () => {
    for (const interpreted of [false, true]) {
        const backend = interpreted ? 'interpreter' : 'JavaScript JIT';
        it(`exposes retail boot switches and disc mode on the ${backend}`, () => {
            const {call} = syscallFixture(interpreted);
            const debug = (nid: number, ...args: number[]) => call('KDebugForKernel', nid, ...args);
            assert.equal(debug(0x43F0F8AB), 0);
            assert.equal(debug(0x6CB0BDA4), 0);
            for (const nid of [0x24C32559, 0x86010FCB]) {
                for (const bit of [0, 24, 31, 32, 63]) assert.equal(debug(nid, bit), 0);
                assert.equal(debug(nid, -1), SceKernelErrors.ERROR_ERROR);
                assert.equal(debug(nid, 64), SceKernelErrors.ERROR_ERROR);
            }
            assert.equal(debug(0x47570AC5), 0);
            assert.equal(debug(0xACF427DC), debug(0x86010FCB, 30));
            assert.equal(call('SystemCtrlForKernel', 0x22A45DB7), 0);
            assert.equal(call('SystemCtrlForUser', 0x22A45DB7), 0);
            assert.equal(debug(0xB41E2430), 0);
            assert.equal(debug(0x27B23800), 1);
        });

        it(`stores separate SM1 and DECI2 operations through the ${backend}`, () => {
            const {memory, call} = syscallFixture(interpreted);
            const debug = (nid: number, ...args: number[]) => call('KDebugForKernel', nid, ...args);
            const table = 0x08830000;
            memory.memset(table, 0xa5, 60);
            assert.equal(debug(0xE892D9A1), 0);
            assert.equal(debug(0xF339073C), 0);
            assert.equal(debug(0x02668C61, table), 0);
            assert.equal(debug(0x604276EB, 0xD2345678), 0);
            assert.equal(debug(0xE892D9A1), table);
            assert.equal(debug(0xF339073C), 0xD2345678);
            assert.equal(debug(0x02668C61, 0x100), SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR);
            assert.equal(debug(0xE892D9A1), table);
            assert.ok(memory.readBytes(table, 60).every(byte => byte === 0xa5));
            assert.equal(debug(0x02668C61, 0), 0);
            assert.equal(debug(0xE892D9A1), 0);
            assert.equal(debug(0xF339073C), 0xD2345678);
            assert.equal(debug(0x604276EB, 0), 0);
            assert.equal(debug(0xF339073C), 0);
        });
    }

    for (const backend of ['javascript', 'interpreter', 'wasm'] as const) {
        it(`dispatches a registered Kprintf formatter with PSP varargs on ${backend}`, async () => {
            const emulator = new Emulator();
            emulator.cpuConfig.backend = backend;
            emulator.start();
            const {threadManager} = emulator.context;
            const resumeScheduler = threadManager.pauseForSnapshot();
            try {
                const kernel = threadManager.create('Kprintf kernel', 0, 0x20, 0x2000, PspThreadAttributes.Kernel);
                const user = threadManager.create('Kprintf user', 0, 0x20, 0x2000, PspThreadAttributes.User);
                const interpreted = backend === 'interpreter';
                const {memory, state, call} = syscallFixture(interpreted, emulator.context, kernel.state);
                const {call: callUser} = syscallFixture(interpreted, emulator.context, user.state);
                const debug = (nid: number, ...args: number[]) => call('KDebugForKernel', nid, ...args);
                const format = 0x08830000, callback = 0x08820000, work = format + 0x80;
                const stack = kernel.stackPartition.high - 0x80;
                const userStack = user.stackPartition.high - 0x80;
                memory.getPointerStream(format)!.writeStringz('%d %lld %d %d %d %d %d');
                memory.memset(work, 0, 0x44);
                state.SP = stack;
                user.state.SP = userStack;
                memory.sw(stack, 0x88888888);
                memory.sw(stack + 4, 0x99999999);
                memory.sw(userStack, 0x88888888);
                memory.sw(userStack + 4, 0x99999999);

                const assembler = new MipsAssembler();
                assembler.assembleToMemory(memory, callback, [
                    'sw $5, 0($4)', 'sw $7, 4($4)', 'sw $28, 8($4)', 'sw $6, 12($4)',
                    'nop', 'sw $8, 16($4)',
                    'j inspect', 'nop', ':inspect',
                    'lw $8, 0($6)', 'sw $8, 20($4)', 'lw $8, 4($6)', 'sw $8, 24($4)',
                    'lw $8, 8($6)', 'sw $8, 28($4)', 'lw $8, 24($6)', 'sw $8, 32($4)',
                    'lw $8, 28($6)', 'sw $8, 36($4)', 'lw $8, 32($6)', 'sw $8, 40($4)',
                    'addiu $2, $0, -37', 'jr $31', 'nop',
                ]);
                memory.sw(callback + 16, 0x70080024); // mfic $8, $0
                state.GP = 0x12345678;
                debug(0x7CEB2C09, callback, work);
                state.GP = 0x01020304;
                assert.equal(debug(0x84F370BC, format), 0);
                assert.equal(memory.lwu(work), 0);
                const blocks = backend === 'wasm' ? state.icache.prepareWasmBlocks()! : undefined;
                if (blocks) await blocks.flush();
                assert.equal(debug(0x5282DD5E, 56), 0);
                assert.equal(debug(0xB20CABDB, 56), 1);
                assert.equal(debug(0x6CB0BDA4), 0x01000000);

                const args = [format, 0x11111111, 0x22222222, 0x33333333, 4, 5, 6, 0x77777777];
                assert.equal(debug(0x84F370BC, ...args), 0xFFFFFFDB);
                assert.equal(memory.lwu(work + 4), 0);
                assert.equal(memory.lwu(work + 12), stack - 28);
                assert.equal(callUser('SysMemUserForUser', 0x13A5ABEF, ...args), 0xFFFFFFDB);
                const expected = [
                    format, 1, 0x12345678, userStack - 28, 0, 0x11111111, 0x22222222, 0x33333333,
                    0x77777777, 0x88888888, 0x99999999,
                ];
                expected.forEach((value, i) => assert.equal(memory.lwu(work + i * 4), value));
                assert.equal(state.SP, stack);
                assert.equal(state.GP, 0x01020304);
                assert.equal(state.IC, 1);
                assert.equal(callUser('SysMemUserForUser', 0x13A5ABEF, 0x88830000), SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR);
                assert.equal(callUser('KDebugForKernel', 0xEE75658D, 56), SceKernelErrors.ERROR_ERROR);
                assert.equal(debug(0xEE75658D, 56), 1);
                assert.equal(debug(0xEFF672D1, 56), 0);
                assert.equal(debug(0x84F370BC, format), 0);
                assert.equal(memory.lwu(work + 4), 1);

                const replacement = callback + 0x100;
                assembler.assembleToMemory(memory, replacement, ['sw $28, 0($4)', 'addiu $2, $0, 42', 'jr $31', 'nop']);
                if (blocks) {
                    state.icache.prepareWasmRegion(replacement, blocks);
                    await blocks.flush();
                }
                debug(0xE201A0D8, replacement, work + 0x40);
                debug(0x5282DD5E, 56);
                assert.equal(debug(0x84F370BC, format), 42);
                assert.equal(memory.lwu(work + 0x40), 0x01020304);
                debug(0xE201A0D8, 0, 0);
                assert.equal(debug(0x84F370BC, 0), 0);
                assert.equal(debug(0x5282DD5E, 31), 0);
                assert.equal(debug(0xD636B827), 0x80000000);
                assert.equal(debug(0xEE75658D, 31), 1);
                assert.equal(debug(0xD636B827), 0);
                assert.equal(debug(0xB20CABDB, 64), SceKernelErrors.ERROR_ERROR);
            } finally {
                resumeScheduler();
                emulator.stop();
            }
        });
    }
});
