import {CpuSpecialAddresses} from '../../src/core/cpu/cpu_core';
import {CpuExecutor} from '../../src/core/cpu/cpu_executor';
import {interpretCpuInstruction} from '../../src/core/cpu/cpu_interpreter';
import {Emulator} from '../../src/emu/emulator';
import {ProgramExitException} from '../../src/global/utils';
import {SceKernelErrors} from '../../src/hle/SceKernelErrors';
import {PspThreadAttributes} from '../../src/hle/manager/thread';
import {assert, describe, it} from '../@microtest';
import {syscallFixture} from './syscallFixture';

describe('PSP exception handlers', () => {
    for (const [mode, backend] of [['javascript', 'JavaScript JIT'], ['interpreter', 'interpreter'], ['wasm', 'Wasm']] as const) {
        it(`delivers reserved instructions at their guest PC on the ${backend}`, async () => {
            const emulator = new Emulator();
            emulator.cpuConfig.backend = mode;
            emulator.start();
            const {context} = emulator;
            const {threadManager} = context;
            const resumeScheduler = threadManager.pauseForSnapshot();
            try {
                const kernel = threadManager.create('exception manager', 0, 0x20, 0x2000, PspThreadAttributes.Kernel);
                const guest = threadManager.create('reserved instruction guest', 0, 0x21, 0x2000);
                const {memory, call} = syscallFixture(emulator.interpreted, context, kernel.state);
                const {state} = syscallFixture(emulator.interpreted, context, guest.state);
                const library = 'ExceptionManagerForKernel', result = 0x08830000, entry = result + 0x100;
                const handler = result + 0x400, resume = entry + 0x80;
                const reservedWord = 0x0000003f; // Unassigned Allegrex SPECIAL function.
                const install = (address: number, words: number[]) => {
                    words.forEach((word, index) => memory.sw(address + index * 4, word));
                };
                install(handler, [0, 0, 0x3c080883, 0x40097000, 0xad090000, // EPC
                    0x40096800, 0xad090004, 0x40096000, 0xad090008, // Cause and Status
                    0x40492000, 0xad09000c, 0x40492800, 0xad090010, // Saved v0 and v1
                    0x40907000, 0x42000018]); // mtc0 s0, EPC; eret
                install(entry, [0x240a0042, reservedWord]); // Complete the preceding instruction before raising RI.
                install(entry + 0x10, [0x10000003, reservedWord]); // Taken branch.
                install(entry + 0x20, [0x14000003, reservedWord]); // Untaken branch with an executed slot.
                install(entry + 0x30, [0x54000003, reservedWord, 0x2402002a, 0x03e00008, 0]); // Annulled slot.
                install(resume, [0x03e00008, 0x24020021]);

                const run = (pc: number, resumeSlot = false, compiledFault = false) => {
                    memory.memset(result, 0, 20);
                    state.setPC(pc);
                    state.RA = CpuSpecialAddresses.EXIT_INTERRUPT;
                    state.setGPR(16, resume);
                    state.V0 = 0x12345678;
                    state.V1 = 0x87654321;
                    // A stored state can resume at the slot after an interpreter step.
                    if (resumeSlot) interpretCpuInstruction(state);
                    if (compiledFault) {
                        assert.ok(state.icache.blocks!.execute(state));
                        assert.equal(state.PC, handler + 8);
                        assert.equal(state.IDATA, reservedWord);
                    }
                    CpuExecutor.executeAtPC(state);
                };
                const verify = (pc: number, epc: number, delayed: boolean, resumeSlot = false, compiledFault = false) => {
                    run(pc, resumeSlot, compiledFault);
                    assert.equal(memory.lwu(result), epc);
                    assert.equal(memory.lwu(result + 4), delayed ? 0x80000028 : 0x28);
                    assert.equal(memory.lwu(result + 8) & 2, 2);
                    assert.equal(memory.lwu(result + 12), 0x12345678);
                    assert.equal(memory.lwu(result + 16), 0x87654321);
                    assert.equal(state.readCop0(12) & 2, 0);
                    assert.equal(state.V0, 0x21);
                };
                assert.equal(call(library, 0x7C11759D, 10, 0, handler), 0);
                verify(entry, entry + 4, false);
                assert.equal(state.getGPR(10), 0x42);
                verify(entry + 0x10, entry + 0x10, true);
                verify(entry + 0x20, entry + 0x20, true);
                verify(entry + 0x20, entry + 0x20, true, true);
                run(entry + 0x30);
                assert.equal(memory.lwu(result), 0);
                assert.equal(state.V0, 0x2a);
                if (mode === 'wasm') {
                    const blocks = state.icache.blocks!;
                    state.icache.prepareWasmRegion(entry + 4, blocks);
                    await blocks.flush();
                    verify(entry, entry + 4, false, false, true);
                    verify(entry + 4, entry + 4, false, false, true);
                    verify(entry + 0x10, entry + 0x10, true, false, true);
                    verify(entry + 0x20, entry + 0x20, true, false, true);
                    run(entry + 0x30);
                    assert.equal(memory.lwu(result), 0);
                    assert.equal(state.V0, 0x2a);
                    assert.equal(emulator.cpuConfig.compilation.javascript.count, 0);
                }

                assert.equal(call(library, 0x54B0CAD2, 10, handler), 0);
                const unhandled = await assert.catchExceptionAsync(() => run(entry));
                assert.ok(ProgramExitException.is(unhandled));
                assert.equal(call(library, 0x565C0B0E, handler), 0);
                verify(entry, entry + 4, false);
            } finally {
                resumeScheduler();
                emulator.stop();
            }
        });

        it(`chains priority handlers by exception code on the ${backend}`, () => {
            const emulator = new Emulator();
            emulator.cpuConfig.backend = mode;
            emulator.start();
            const {context} = emulator;
            const {threadManager} = context;
            const resumeScheduler = threadManager.pauseForSnapshot();
            try {
                const kernel = threadManager.create('exception manager', 0, 0x20, 0x2000, PspThreadAttributes.Kernel);
                const guest = threadManager.create('exception guest', 0, 0x21, 0x2000);
                const {memory, call} = syscallFixture(emulator.interpreted, context, kernel.state);
                const {call: userCall, state} = syscallFixture(emulator.interpreted, context, guest.state);
                const library = 'ExceptionManagerForKernel', result = 0x08830000, entry = result + 0x100;
                const fallback = result + 0x200, normal = result + 0x300, high = result + 0x400;
                const equal = result + 0x500, other = result + 0x600;
                const install = (address: number, tag: number, tail: boolean) => {
                    const words = [
                        0, 0,
                        0x3c080883,                          // lui t0, 0x0883
                        0x8d090000, 0x00094900,               // lw t1, 0(t0); sll t1, t1, 4
                        0x35290000 | tag, 0xad090000,         // Append the tag to the guest trace.
                        ...(tail ? [0x40907000, 0x42000018] : // mtc0 s0, EPC; eret
                            [0x8c59fff8, 0x03200008, 0x03201021]), // Load the chain link and jump to it.
                    ];
                    words.forEach((word, index) => memory.sw(address + index * 4, word));
                };
                install(fallback, 1, true);
                install(normal, 2, false);
                install(high, 3, false);
                install(equal, 4, false);
                install(other, 5, true);
                memory.sw(entry, 0x0000000d); // break
                memory.sw(entry + 4, 0x03e00008); // jr ra
                const run = (trace: number) => {
                    memory.sw(result, 0);
                    state.setPC(entry);
                    state.RA = CpuSpecialAddresses.EXIT_INTERRUPT;
                    state.setGPR(16, entry + 4);
                    CpuExecutor.executeAtPC(state);
                    assert.equal(memory.lwu(result), trace);
                    assert.equal(state.readCop0(12) & 2, 0);
                };

                assert.equal(call(library, 0x3FB264FC, -1, normal), 0x80020032);
                assert.equal(call(library, 0x5A837AD4, 32, 0, high), 0x80020032);
                assert.equal(userCall(library, 0xFBC2353A, 9, normal), SceKernelErrors.ERROR_KERNEL_ILLEGAL_PERMISSION_CALL);
                assert.equal(call(library, 0x565C0B0E, fallback), 0);
                assert.equal(call(library, 0xDF83875E), fallback + 8);
                assert.equal(call(library, 0xFBC2353A, 4, other), 0);
                assert.equal(call(library, 0x3FB264FC, 9, normal), 0);
                assert.equal(call(library, 0x5A837AD4, 9, 1, high), 0);
                assert.equal(call(library, 0x7C11759D, 9, 5, equal), 0);
                assert.equal(call(library, 0xFBC2353A, 4, normal | 0x40000000), 0x80020034);
                assert.equal(call(library, 0x565C0B0E, normal), 0x80020034);
                assert.equal(memory.lwu(equal), high + 8);
                assert.equal(memory.lwu(high), normal + 8);
                assert.equal(memory.lwu(normal), fallback + 8);
                assert.equal(memory.lwu(other), fallback + 8);
                run(0x4321);

                assert.equal(call(library, 0x1AA6CFFA, 4, high), 0x80020033);
                assert.equal(call(library, 0x54B0CAD2, 9, high), 0);
                assert.equal(memory.lwu(high), 0);
                assert.equal(memory.lwu(equal), normal + 8);
                run(0x421);
                assert.equal(call(library, 0x1AA6CFFA, 9, equal | 0x40000000), 0);
                assert.equal(call(library, 0x1AA6CFFA, 9, normal), 0);
                run(0x1);
                assert.equal(call(library, 0x291FF031, fallback), 0);
                assert.equal(memory.lwu(other), 0);
                assert.equal(call(library, 0x0A998599, fallback), 0);
                assert.equal(memory.lwu(other), fallback + 8);
                assert.equal(call(library, 0x54B0CAD2, 4, other), 0);
            } finally {
                resumeScheduler();
                emulator.stop();
            }
        });

        it(`registers PSP handler records and dispatches BREAK with EPC and Cause on the ${backend}`, () => {
            const emulator = new Emulator();
            emulator.cpuConfig.backend = mode;
            emulator.start();
            const {context} = emulator;
            const {threadManager} = context;
            const resumeScheduler = threadManager.pauseForSnapshot();
            try {
                const kernel = threadManager.create('exception manager', 0, 0x20, 0x2000, PspThreadAttributes.Kernel);
                const guest = threadManager.create('exception guest', 0, 0x21, 0x2000);
                const {memory, call} = syscallFixture(emulator.interpreted, context, kernel.state);
                const {call: userCall, state} = syscallFixture(emulator.interpreted, context, guest.state);
                const library = 'ExceptionManagerForKernel', result = 0x08830000, entry = result + 0x100;
                const first = result + 0x400, second = result + 0x600, resume = entry + 0x20;
                const install = (address: number, tag: number) => {
                    const words = [
                        0, 0, // ExceptionMan owns the link word, and enters at address + 8.
                        0x3c080883,                          // lui t0, 0x0883
                        0x24090000 | tag, 0xad090014,         // Store the handler tag.
                        0x40097000, 0xad090000,               // mfc0 t1, EPC
                        0x40096800, 0xad090004,               // mfc0 t1, Cause
                        0x40096000, 0xad090008,               // mfc0 t1, Status
                        0x40492000, 0xad09000c,               // cfc0 t1, $4 (v0)
                        0x40492800, 0xad090010,               // cfc0 t1, $5 (v1)
                        0x40907000, 0x42000018,               // mtc0 s0, EPC; eret
                    ];
                    words.forEach((word, index) => memory.sw(address + index * 4, word));
                };
                const get = () => call(library, 0x27E6A663);
                const release = (address: number) => call(library, 0x409DBB53, address);
                const run = (address: number, cause: number, tag: number) => {
                    memory.memset(result, 0, 28);
                    state.setPC(address);
                    state.RA = CpuSpecialAddresses.EXIT_INTERRUPT;
                    state.setGPR(16, resume);
                    state.V0 = 0x12345678;
                    state.V1 = 0x87654321;
                    CpuExecutor.executeAtPC(state);
                    assert.equal(memory.lwu(result), address);
                    assert.equal(memory.lwu(result + 4), cause);
                    assert.equal(memory.lwu(result + 8) & 2, 2);
                    assert.equal(memory.lwu(result + 0x0c), 0x12345678);
                    assert.equal(memory.lwu(result + 0x10), 0x87654321);
                    assert.equal(memory.lwu(result + 0x14), tag);
                    assert.equal(memory.lwu(result + 0x18), 1);
                    assert.equal(state.readCop0(12) & 2, 0);
                };
                const brk = 0x0000000d;
                memory.sw(entry, brk);
                memory.sw(entry + 8, 0x10000003); // Taken branch with BREAK in its delay slot.
                memory.sw(entry + 12, brk);
                memory.sw(entry + 0x20, 0x3c080883);
                memory.sw(entry + 0x24, 0x24090001);
                memory.sw(entry + 0x28, 0xad090018);
                memory.sw(entry + 0x2c, 0x03e00008);
                memory.sw(entry + 0x30, 0);
                install(first, 1);
                install(second, 2);
                assert.equal(get(), 0);
                assert.equal(userCall(library, 0x565C0B0E, first), SceKernelErrors.ERROR_KERNEL_ILLEGAL_PERMISSION_CALL);
                assert.equal(call(library, 0x565C0B0E, 0), SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR);
                assert.equal(call(library, 0x565C0B0E, first), 0);
                assert.equal(get(), first + 8);
                run(entry, 9 << 2, 1);
                assert.equal(call(library, 0x0A998599, second), 0);
                assert.equal(get(), second + 8);
                assert.equal(memory.lwu(second), first + 8);
                assert.equal(call(library, 0x565C0B0E, second), 0x80020034);
                run(entry, 9 << 2, 2);
                run(entry + 8, 0x80000024, 2);
                assert.equal(release(first), 0);
                assert.equal(memory.lwu(second), 0);
                assert.equal(release(first), 0x80020033);
                assert.equal(call(library, 0x565C0B0E, first), 0);
                assert.equal(release(first), 0);
                run(entry, 9 << 2, 2);
                assert.equal(release(second), 0);
                assert.equal(get(), 0);
            } finally {
                resumeScheduler();
                emulator.stop();
            }
        });
    }
});
