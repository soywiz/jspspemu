import {CpuConfig, CpuSpecialAddresses, CpuState, NativeFunction, SyscallManager} from '../../src/core/cpu/cpu_core';
import {CpuExecutor} from '../../src/core/cpu/cpu_executor';
import {CpuDataCache, DataCacheOperation} from '../../src/core/cpu_data_cache';
import {Memory, TestMemory} from '../../src/core/memory';
import {CpuBreakException, InterruptBreakException} from '../../src/global/utils';
import {KernelClock} from '../../src/hle/manager/kernelclock';
import {UtilsForUser} from '../../src/hle/module/UtilsForUser';
import {UtilsForKernel} from '../../src/hle/module/UtilsForKernel';
import type {EmulatorContext} from '../../src/emu/context';
import {assert, describe, it, Object_definePropertyTemporarilly} from '../@microtest';

describe('Dynarec regions', () => {
    const entry = 0x100;
    const add = 0x24210001; // addiu r1, r1, 1
    const ret = 0x03e00008; // jr ra

    function cpu() {
        const state = new CpuState(new TestMemory(0x20000), new SyscallManager({}), new CpuConfig());
        state.setPC(entry);
        state.RA = CpuSpecialAddresses.EXIT_INTERRUPT;
        return state;
    }

    it('reuses distinct scheduler and interrupt signals with their original meanings', async () => {
        const state = cpu();
        const yieldThread = () => assert.catchExceptionAsync(() => state.throwEndCycles());
        const resumeThread = () => assert.catchExceptionAsync(() => state.throwEndCycles(true));
        const returnFromInterrupt = () => assert.catchExceptionAsync(() => state.throwInterruptBreakException());
        const yielded = await yieldThread(), resumed = await resumeThread(), interrupted = await returnFromInterrupt();
        assert.ok(CpuBreakException.is(yielded));
        assert.ok(CpuBreakException.is(resumed));
        assert.ok(InterruptBreakException.is(interrupted));
        assert.equal(yielded.resumeCurrentThread, false);
        assert.equal(resumed.resumeCurrentThread, true);
        assert.equal(await yieldThread(), yielded);
        assert.equal(await resumeThread(), resumed);
        assert.equal(await returnFromInterrupt(), interrupted);
    });

    it('compiles a named region directly and binds its guest jump targets', () => {
        const state = cpu(), target = 0x300;
        state.memory.sw(entry, 0x08000000 | (target >>> 2));
        state.memory.sw(entry + 4, add);
        state.memory.sw(target, ret);
        state.memory.sw(target + 4, add);
        const parameters: string[][] = [];
        const FunctionWithTrace = new Proxy(Function, {
            construct(factory, args) {
                if (args[0] === 'args') parameters.push(args.slice(0, -1));
                return Reflect.construct(factory, args);
            },
        });
        const compiled = Object_definePropertyTemporarilly(globalThis, 'Function', {
            configurable: true, value: FunctionWithTrace,
        }, () => state.icache.functionGenerator.create(entry, 0));
        assert.equal(parameters.map(names => names.join()).join(';'), 'args,state,clock');
        assert.equal(compiled.func.name, 'func_0x00000100');

        compiled.func(state, state.kernelClock);
        assert.equal(state.getGPR(1), 1);
        assert.equal(state.PC, target);
        state.jumpCall!.execute(state);
        assert.equal(state.getGPR(1), 2);
        assert.equal(state.PC, CpuSpecialAddresses.EXIT_INTERRUPT);
    });

    it('binds floating-point views once per execution of a shared compiled region', () => {
        const state = cpu();
        const other = state.clone();
        const code = [0x460208c0, 0x46011902, ret, 0]; // f3 = f1 + f2, f4 = f3 * f1
        code.forEach((word, i) => state.memory.sw(entry + i * 4, word));
        const block = state.getFunction(entry);
        for (const [thread, x] of [[state, 2], [other, 3]] as const) {
            const registers = thread.fpr;
            registers[1] = x;
            registers[2] = 4;
            let reads = 0;
            Object_definePropertyTemporarilly(thread, 'fpr', {
                configurable: true, get: () => { reads++; return registers; },
            }, () => block.execute(thread));
            assert.equal(reads, 1);
        }
        assert.equal(state.fpr[4], 12);
        assert.equal(other.fpr[4], 21);
    });

    it('uses fast scalar math only with compatible live FCR31 settings', () => {
        const state = cpu();
        // add.s, sub.s, mul.s, div.s with f1 and f2 as inputs
        for (let op = 0; op < 4; op++) state.memory.sw(entry + op * 4, 0x46020800 | ((3 + op) << 6) | op);
        state.memory.sw(entry + 16, ret);
        state.memory.sw(entry + 20, 0);
        const block = state.getFunction(entry);
        function run(control: number, left = 1, right = 2 ** -24) {
            state.setPC(entry);
            state.fcr31 = control;
            state.fpr[1] = left;
            state.fpr[2] = right;
            block.execute(state);
            return state.fcr31;
        }
        assert.equal(run(0), 4); // Inexact sticky flag from add.s
        state.config.vfpuPrecision = 'fast';
        assert.equal(run(0), 0);
        assert.equal(state.fpr[3], 1);
        assert.equal(state.fpr[4], 1 - 2 ** -24);
        assert.equal(state.fpr[5], 2 ** -24);
        assert.equal(state.fpr[6], 2 ** 24);
        run(2); // round up
        assert.equal(state.fpr[3], 1 + 2 ** -23);
        assert.equal(run(0x800) & 4, 4); // exception enables
        run(1 << 24, 2 ** -126, 0.5); // flush subnormal product
        assert.equal(state.fpr[5], 0);
        state.config.vfpuPrecision = 'accurate';
        assert.equal(run(0), 4);
    });

    it('emits VFPU sign operations with clear or known prefixes and falls back at linked entries', () => {
        const state = cpu();
        const code = [
            0xd0028080, // vneg.q C000, C000, with the current prefix state.
            0xdc0070a3, // S selects 1/2, 0, 2, z before VABS forces absolute.
            0xde000200, // Preserve y in the destination.
            0xd0018080, // vabs.q C000, C000.
            ret, 0,
        ];
        code.forEach((word, i) => state.memory.sw(entry + i * 4, word));
        const runSign = state.vfpuSign.bind(state);
        let calls = 0;
        state.vfpuSign = (...args) => { calls++; runSign(...args); };
        const reset = () => {
            state.setPC(entry);
            state.vfpr_i[0] = 0x7f800123;
            state.vfpr_i[32] = 0;
            state.vfpr_i[64] = 0xff800321;
            state.vfpr_i[96] = 0x3f800000;
        };

        reset();
        const block = state.getFunction(entry);
        block.execute(state);
        assert.equal(calls, 0);
        assert.equal(state.vfpr[0], Math.fround(1 / 6));
        assert.equal(state.vfpr_i[32], -0x80000000);
        assert.equal(state.vfpr_i[64], 0x3e800000);
        assert.equal(state.vfpr_i[96], 0x7f800321);
        assert.equal(state.hasVfpuPrefix, false);

        reset();
        state.setVpfxs(0xe1);
        block.execute(state);
        assert.equal(calls, 1);
        assert.equal(state.vfpr_i[32] >>> 0, 0xff800123);
        assert.equal(state.hasVfpuPrefix, false);
    });

    it('emits raw VFPU moves while keeping the masked and invalid source latch semantics', () => {
        const code = [
            0xd0008080, // vmov.q C000, C000, with the incoming prefix state.
            0xdc00a0e1, // Swap x/y, substitute constants in y/w.
            0xde000400, // Keep the old z register but latch its source.
            0xd0008080, // vmov.q C000, C000.
            0xdc010003, // Negate the invalid w selector for a scalar.
            0xd0000001, // vmov.s S001, S000.
            ret, 0,
        ];
        function prepare(interpreted: boolean) {
            const state = cpu();
            state.config.interpreted = interpreted;
            code.forEach((word, i) => state.memory.sw(entry + i * 4, word));
            return state;
        }
        const state = prepare(false);
        const reference = prepare(true);
        const move = state.vfpuMove.bind(state);
        let calls = 0;
        state.vfpuMove = (...args) => { calls++; move(...args); };
        for (const [prefix, slowMoves] of [[undefined, 0], [0xe4, 0], [0xe1, 1]] as const) {
            for (const current of [state, reference]) {
                current.setPC(entry);
                current.vfpr_i[0] = 0x7f800123;
                current.vfpr_i[32] = -0x80000000;
                current.vfpr_i[64] = 0xff800321;
                current.vfpr_i[96] = 0x3f800000;
                current.setVpfxt(0);
                if (prefix !== undefined) current.setVpfxs(prefix);
                CpuExecutor.executeAtPC(current);
            }
            assert.equal(JSON.stringify(state.vfpr_i), JSON.stringify(reference.vfpr_i));
            assert.equal(JSON.stringify(state.vfpuSourceLatch), JSON.stringify(reference.vfpuSourceLatch));
            assert.equal(state.hasVfpuPrefix, false);
            assert.equal(state.vfpr_i[1], -0x80000000);
            assert.equal(calls, slowMoves);
        }
    });

    it('emits fast VFPU arithmetic and keeps exceptional values and inherited prefixes exact', () => {
        const code = [
            0x64050406, // vmul.s S012, S010, S011.
            0xdd0000d5, // Broadcast y of T for the triple.
            0x60208000, // vadd.t C000, C000, R000, with overlapping inputs.
            0xdc0000c9, // Use y, z, x for the next triple.
            0xde000200, // Preserve y in the destination.
            0x65028000, // vscl.t C000, C000, S002.
            0x60a08000, // vsub.t C000, C000, R000.
            ret, 0,
        ];
        function prepare(interpreted: boolean) {
            const state = cpu();
            state.config.interpreted = interpreted;
            code.forEach((word, i) => state.memory.sw(entry + i * 4, word));
            return state;
        }
        const state = prepare(false);
        const reference = prepare(true);
        const multiply = state.vfpuMultiply.bind(state), addSubtract = state.vfpuAddSubtract.bind(state);
        let calls = 0;
        state.vfpuMultiply = (...args) => { calls++; multiply(...args); };
        state.vfpuAddSubtract = (...args) => { calls++; addSubtract(...args); };
        const cases = [
            {left: 0x80800000, right: 0x3f7fffff, prefix: undefined, fast: true, helperCalls: 0},
            {left: 0xff800123, right: 0x3f800000, prefix: undefined, fast: true, helperCalls: 1},
            {left: 0x3f800000, right: 0x3f800000, prefix: 0x10000, fast: true, helperCalls: 1},
            {left: 0x3f800000, right: 0x3f800000, prefix: undefined, fast: false, helperCalls: 4},
        ];
        for (const {left, right, prefix, fast, helperCalls} of cases) {
            calls = 0;
            state.config.vfpuPrecision = fast ? 'fast' : 'accurate';
            for (const current of [state, reference]) {
                current.setPC(entry);
                current.vfpr.fill(2);
                current.vfpr_i[4] = left;
                current.vfpr_i[5] = right;
                if (prefix !== undefined) current.setVpfxs(prefix);
                CpuExecutor.executeAtPC(current);
            }
            assert.equal(JSON.stringify(state.vfpr_i), JSON.stringify(reference.vfpr_i));
            assert.equal(state.hasVfpuPrefix, false);
            assert.equal(calls, helperCalls);
        }
    });

    it('only carries the old FPU condition into an immediately following branch', () => {
        function compare(op: number, left: number, right: number, gap: boolean) {
            const state = cpu();
            state.fpr[1] = left;
            state.fpr[2] = right;
            const code = [0x46020830 | op, ...(gap ? [0] : []), 0x45010002, 0, add, ret, 0];
            code.forEach((value, index) => state.memory.sw(entry + 4 * index, value));
            let checks = 0;
            const boundary = state.checkCycleBoundary.bind(state);
            state.checkCycleBoundary = due => { checks++; boundary(due); };
            state.getFunction(entry).execute(state);
            if (gap) assert.equal(checks, 0);
            return state.getGPR(1);
        }
        // BC1T skips the increment when it sees a true condition.
        assert.equal(compare(12, 1, 2, false), 1);
        assert.equal(compare(12, 1, 2, true), 0);
        assert.equal(compare(14, 2, 2, true), 0);
        assert.equal(compare(2, 0, -0, true), 0);
        assert.equal(compare(4, NaN, 2, true), 1);
        assert.equal(compare(6, 2, NaN, true), 1);
    });

    it('counts compiled instructions without entering the full clock check in each block', () => {
        const state = cpu();
        const clock = new KernelClock(() => {});
        Object.defineProperty(state, 'kernelClock', {value: clock});
        state.executionDeadline = Number.MAX_VALUE;
        state.memory.sw(entry, add);
        state.memory.sw(entry + 4, ret);
        state.memory.sw(entry + 8, 0);
        let checks = 0;
        state.checkCycleBoundary = () => { checks++; };
        state.getFunction(entry).execute(state);
        assert.equal(checks, 0);
        assert.equal(clock.microseconds * 222, 3);
        assert.equal(state.getGPR(1), 1);
        assert.equal(state.PC, CpuSpecialAddresses.EXIT_INTERRUPT);
    });

    it('uses the guest clock for compiled runs and clears expired FPU hazards without a deadline', () => {
        const state = cpu();
        const advances: number[] = [];
        class ObservedClock extends KernelClock {
            advance(cycles: number) {
                advances.push(cycles);
                return super.advance(cycles);
            }
        }
        const clock = new ObservedClock(() => {});
        clock.setCpuFrequency(333);
        state.memory.sw(entry, add);
        state.memory.sw(entry + 4, ret);
        state.memory.sw(entry + 8, add);
        state.compareFpu(1, 2, 4, entry - 8);
        state.getFunction(entry).execute(state, clock);
        assert.equal(advances.join(), '0,1,2');
        assert.equal(clock.microseconds, 3 / 333);
        assert.ok(state.readFpuBranchCondition(entry - 4));
        assert.equal(state.getGPR(1), 2);

        // The branch can also be the entry when a deadline interrupted the block.
        advances.length = 0;
        state.setPC(entry + 4);
        state.getFunction(entry + 4).execute(state, clock);
        assert.equal(advances.join(), '0,2');
        assert.ok(Math.abs(clock.microseconds * 333 - 5) < 1e-12);
        assert.equal(state.getGPR(1), 3);
    });

    it('yields at a compiled block boundary as soon as the PSP clock reaches a deadline', () => {
        const state = cpu();
        const clock = new KernelClock(() => {});
        Object.defineProperty(state, 'kernelClock', {value: clock});
        state.executionDeadline = Number.MAX_VALUE;
        state.memory.sw(entry, add);
        state.memory.sw(entry + 4, ret);
        state.memory.sw(entry + 8, add);
        clock.schedule(1 / 222, () => {});
        let yielded = false;
        try { state.getFunction(entry).execute(state); }
        catch (error) {
            if (!CpuBreakException.is(error)) throw error;
            yielded = true;
        }
        assert.ok(yielded);
        assert.equal(state.PC, entry + 4);
        assert.equal(state.getGPR(1), 1);
        assert.ok(clock.runDue());
        state.getFunction(state.PC).execute(state);
        assert.equal(state.PC, CpuSpecialAddresses.EXIT_INTERRUPT);
        assert.equal(state.getGPR(1), 2);
        assert.equal(clock.microseconds * 222, 3);
    });

    it('reuses the correct compiled entry when two guest addresses use the same recent slot', () => {
        const state = cpu();
        const other = entry + 0x4000;
        const firstEntry = state.getFunction(entry), otherEntry = state.getFunction(other);
        assert.ok(firstEntry !== otherEntry);
        assert.equal(state.getFunction(entry), firstEntry);
        assert.equal(state.getFunction(other), otherEntry);
    });

    it('runs a JR syscall stub without compiling a function and aligns its return target', () => {
        let compiled = 0;
        const FunctionWithTrace = new Proxy(Function, {
            construct(factory, args) {
                if (args[0] === 'args') compiled++;
                return Reflect.construct(factory, args);
            },
        });
        for (const register of [0, 8, 31]) {
            const target = register ? 0x300 : 0;
            const state = cpu();
            let syscallPC = -1;
            const native = Object.assign(new NativeFunction(), {call: () => { syscallPC = state.PC; }});
            const id = state.syscallManager.register(native);
            state.setGPR(register, target | 3);
            state.memory.sw(entry, (register << 21) | 8);
            state.memory.sw(entry + 4, (id << 6) | 12);
            state.jumpCall = state.getFunction(0x400);

            Object_definePropertyTemporarilly(globalThis, 'Function', {
                configurable: true, value: FunctionWithTrace,
            }, () => state.getFunction(entry).execute(state));

            assert.equal(syscallPC, target);
            assert.equal(state.PC, target);
            assert.equal(state.jumpCall, null);
        }
        assert.equal(compiled, 0);
    });

    it('polls a due timer at an import stub before invoking the syscall or changing registers', () => {
        const state = cpu();
        const clock = new KernelClock(() => {});
        Object.defineProperty(state, 'kernelClock', {value: clock});
        state.executionDeadline = Number.MAX_VALUE;
        const target = 0x300;
        const stub = state.getFunction(entry);
        const released = [1, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 24, 25];
        let calls = 0;
        const id = state.syscallManager.register(Object.assign(new NativeFunction(), {
            call: () => { calls++; state.V0 = state.getGPR(4) + 1; },
        }));
        state.memory.sw(entry, ret);
        state.memory.sw(entry + 4, (id << 6) | 12);
        state.RA = target;
        for (let register = 1; register < 31; register++) state.setGPR(register, register);
        state.HI = 11;
        state.LO = 13;

        const check = state.checkCycleBoundary.bind(state);
        let polls = 0;
        state.checkCycleBoundary = timerDue => { polls++; check(timerDue); };
        clock.schedule(0, () => {});
        try {
            stub.execute(state);
            throw new Error('Expected to yield for the pending timer');
        } catch (error) {
            if (!CpuBreakException.is(error)) throw error;
        }
        assert.equal(calls, 0);
        assert.equal(state.PC, entry);
        assert.equal(state.getGPR(4), 4);
        assert.ok(clock.runDue());
        stub.execute(state);

        assert.equal(polls, 1);
        assert.equal(calls, 1);
        assert.equal(state.PC, target);
        assert.equal(clock.microseconds, 1 / 222);
        assert.equal(state.HI, 0xdeadbeef | 0);
        assert.equal(state.LO, 0xdeadbeef | 0);
        for (let register = 1; register < 31; register++) {
            const result = register === 2 ? 5 : released.includes(register) ? 0xdeadbeef | 0 : register;
            assert.equal(state.getGPR(register), result);
        }
    });

    it('recompiles a replaced import when a kernel alias is invalidated', () => {
        const kernelEntry = 0x88000100;
        const physicalEntry = kernelEntry & Memory.MASK;
        const state = new CpuState(new TestMemory(physicalEntry + 0x100), new SyscallManager({}), new CpuConfig());
        const syscalls = state.syscallManager;
        const oldImport = Object.assign(new NativeFunction(), {call: () => { state.V0 = 11; }});
        const newImport = Object.assign(new NativeFunction(), {call: () => { state.V0 = 22; }});
        const oldId = syscalls.register(oldImport);
        const newId = syscalls.register(newImport);
        state.memory.sw(kernelEntry, ret);
        state.memory.sw(kernelEntry + 4, (oldId << 6) | 12);
        const compiledImport = state.getFunction(physicalEntry);
        compiledImport.execute(state);
        assert.equal(state.V0, 11);

        syscalls.unregister(oldId);
        state.memory.sw(kernelEntry + 4, (newId << 6) | 12);
        state.icache.invalidateRange(kernelEntry, kernelEntry + 8);

        compiledImport.execute(state);
        assert.equal(state.V0, 22);
    });

    it('rechecks changed overlay code beyond a full I-cache flush requested by the game', () => {
        for (const Utils of [UtilsForUser, UtilsForKernel]) {
            const state = cpu();
            const utils = new Utils({currentInstructionCache: state.icache} as EmulatorContext);
            const target = entry + 0x8000;
            const other = target + 0x100;
            for (const address of [entry, target, other]) {
                state.memory.sw(address, ret);
                state.memory.sw(address + 4, add);
                state.setPC(address);
                state.getFunction(address).execute(state);
            }
            const linked = state.getFunction(target);
            state.memory.sw(target + 4, add + 6);
            state.icache.invalidateRange(entry, entry + 0x4000); // precise loader range
            utils.sceKernelIcacheInvalidateRange(entry, 0x3fc0);
            assert.equal(linked.revision, 0);
            utils.sceKernelIcacheInvalidateRange(entry, 0x4000);
            assert.equal(state.getFunction(other).revision, 0);
            state.setPC(target);
            linked.execute(state);
            assert.equal(state.getGPR(1), 10);
        }
    });

    it('invalidates overlapping code on CACHE hit using the aligned physical instruction line', () => {
        const state = cpu();
        const line = entry + 0x80;
        const target = state.getFunction(line - 4);
        const neighbour = state.getFunction(line + 64);
        for (const address of [line - 4, line + 64]) {
            state.memory.sw(address, ret);
            state.memory.sw(address + 4, add);
            state.setPC(address);
            state.getFunction(address).execute(state);
        }
        state.memory.sw(line, add + 6);
        state.setGPR(4, (line + 64) | 0x80000000);
        state.memory.sw(entry, 0xbc88ffff); // cache 8, -1(r4)
        state.memory.sw(entry + 4, ret);
        state.memory.sw(entry + 8, 0);
        state.setPC(entry);
        state.getFunction(entry).execute(state);
        assert.equal(neighbour.revision, 0);
        state.setPC(line - 4);
        target.execute(state);
        assert.equal(state.getGPR(1), 9);
    });

    it('preserves the uncached bytes through repeated writes to the most recently used way', () => {
        const ram = new Uint8Array(0x10000);
        const cache = new CpuDataCache(ram, 0);
        const firstWay = 0x8000, secondWay = 0xa000;
        ram[secondWay] = 17;
        cache.address(firstWay, false, false);
        cache.address(secondWay, false, false);
        ram[cache.address(secondWay, false, true)] = 35;
        ram[cache.address(secondWay, false, true)] = 53;
        assert.equal(ram[cache.address(secondWay, true, false)], 17);
        cache.applyLine(DataCacheOperation.Writeback, secondWay);
        assert.equal(ram[cache.address(secondWay, true, false)], 53);
    });

    it('inlines only coherent main RAM words and follows mode changes in compiled code', () => {
        class ObservedMemory extends TestMemory {
            calls = 0;
            lw(address: number) { this.calls++; return super.lw(address); }
            sw(address: number, value: number) { this.calls++; super.sw(address, value); }
        }
        const ram = Memory.MAIN_OFFSET;
        const memory = new ObservedMemory(ram + 4096 + 4);
        const state = new CpuState(memory, new SyscallManager({}), new CpuConfig());
        // lw v0, -4(a0) / sw v0, 0(a0) / lwc1 f1, 4(a0) / jr ra / swc1 f1, 8(a0)
        const code = [0x8c82fffc, 0xac820000, 0xc4810004, ret, 0xe4810008];
        code.forEach((value, i) => memory.sw(entry + i * 4, value));
        const fn = state.getFunction(entry);
        const run = (base: number, fast: boolean, calls: number) => {
            memory.setDataCacheEnabled(!fast);
            memory.sw(base, 0x81234567);
            memory.sw(base + 8, 0x7f800123);
            memory.sw(base + 4, 0);
            memory.sw(base + 12, 0);
            state.setPC(entry);
            state.setGPR(4, base + 4);
            state.RA = CpuSpecialAddresses.EXIT_INTERRUPT;
            memory.calls = 0;
            fn.execute(state);
            assert.equal(memory.calls, calls);
            assert.equal(memory.lwu(base + 4), 0x81234567);
            assert.equal(memory.lwu(base + 12), 0x7f800123);
        };
        run(ram, true, 0);
        run(ram + 4096 - 16, true, 0);
        run(ram, false, 4);
        run(Memory.DEFAULT_FRAME_ADDRESS, true, 4);
        run(ram | 0x40000000, true, 4);
        const ports = new Map<number, number>();
        memory.wordMmio = {
            readWord: address => ports.get(address),
            writeWord: (address, value) => { ports.set(address, value); return true; },
        };
        run(0x1c000000, true, 4);
        assert.equal(ports.get(0x1c00000c), 0x7f800123);
        run(ram, true, 0);
    });

    it('accesses one cache line per aligned VFPU quad without changing any register bits', () => {
        class ObservedMemory extends TestMemory {
            accesses = 0;
            protected accessAddress(address: number, size: number, writing = false) {
                if ((address & Memory.MASK) >= Memory.MAIN_OFFSET) this.accesses++;
                return super.accessAddress(address, size, writing);
            }
        }
        const memory = new ObservedMemory(Memory.MAIN_OFFSET + 4096);
        const source = Memory.MAIN_OFFSET, destination = source + 64;
        const words = [0x7f800123, 0x80000000, 0x12345678, 0xfedcba98];
        const code = [0xd8800000, 0xf8a00000, ret, 0]; // lv.q C000, (a0) / sv.q C000, (a1)
        code.forEach((value, i) => memory.sw(entry + i * 4, value));
        for (const interpreted of [false, true]) {
            for (const offset of [0, 4]) {
                words.forEach((value, i) => memory.sw(source + offset + i * 4, value));
                const state = new CpuState(memory, new SyscallManager({}), new CpuConfig(interpreted));
                state.setPC(entry);
                state.RA = CpuSpecialAddresses.EXIT_INTERRUPT;
                state.setGPR(4, source + offset);
                state.setGPR(5, destination + offset);
                memory.accesses = 0;
                CpuExecutor.executeAtPC(state);
                assert.equal(memory.accesses, offset ? 8 : 2);
                for (let i = 0; i < words.length; i++) assert.equal(memory.lwu(destination + offset + i * 4), words[i]);
            }
        }
    });

    it('bounds long runs and reuses the next compiled region when resuming inside one', () => {
        const state = cpu();
        const end = entry + 21000 * 4;
        for (let pc = entry; pc < end; pc += 4) state.memory.sw(pc, add);
        state.memory.sw(end, ret);
        state.memory.sw(end + 4, add);
        state.getFunction(entry).execute(state);
        const boundary = state.PC;
        assert.ok(boundary > entry + 4 && boundary <= entry + 128 * 4);
        CpuExecutor.executeAtPC(state);
        assert.equal(state.getGPR(1), 21001);

        const compiled = state.config.compilation.javascript.count;
        state.setPC(entry + 4);
        state.setGPR(1, 0);
        CpuExecutor.executeAtPC(state);
        assert.equal(state.getGPR(1), 21000);
        assert.equal(state.config.compilation.javascript.count, compiled + 1);

        state.memory.sw(boundary, 0x24210003); // addiu r1, r1, 3
        state.icache.invalidateRange(boundary, boundary + 4);
        state.setPC(entry);
        state.setGPR(1, 0);
        CpuExecutor.executeAtPC(state);
        assert.equal(state.getGPR(1), 21003);
        assert.equal(state.config.compilation.javascript.count, compiled + 2);
    });

    it('leaves distant conditional targets to the dispatcher and annuls an untaken likely slot', () => {
        const state = cpu();
        const target = entry + 0x4000;
        state.memory.sw(entry, 0x50400000 | ((target - entry - 4) >> 2)); // beql r2, zero, target
        state.memory.sw(entry + 4, add);
        state.memory.sw(entry + 8, ret);
        state.memory.sw(entry + 12, 0);
        state.memory.sw(target, ret);
        state.memory.sw(target + 4, add);
        state.setGPR(2, 1);
        CpuExecutor.executeAtPC(state);
        assert.equal(state.getGPR(1), 0);
        const compiled = state.config.compilation.javascript.count;
        state.setPC(entry);
        state.setGPR(2, 0);
        CpuExecutor.executeAtPC(state);
        assert.equal(state.getGPR(1), 2);
        assert.equal(state.config.compilation.javascript.count, compiled + 1);
    });

    it('keeps a reachable loop tail across an unconditional branch and polls each branch once', () => {
        const state = cpu();
        const clock = new KernelClock(() => {});
        const words = [
            0x2442ffff, 0x54400003, 0x24630001, // decrement v0 / bnel v0, zero, tail / increment v1
            0x10000003, 0x24840001,             // b exit / increment a0
            0x08000000 | (entry >>> 2), 0x24a50001, // tail: j entry / increment a1
            ret, 0,
        ];
        words.forEach((word, i) => state.memory.sw(entry + i * 4, word));
        const check = state.checkCompiledCycles.bind(state);
        let exitPolls = 0;
        state.checkCompiledCycles = (...args) => {
            if (state.PC === entry + 12) exitPolls++;
            check(...args);
        };
        state.setGPR(2, 4);
        state.getFunction(entry).execute(state, clock);
        assert.equal(state.PC, CpuSpecialAddresses.EXIT_INTERRUPT);
        assert.equal(exitPolls, 1);
        assert.equal(state.getGPR(3), 3);
        assert.equal(state.getGPR(4), 1);
        assert.equal(state.getGPR(5), 3);
        assert.equal(clock.microseconds, 22 / 222);
    });

    it('calls compiled regions directly and relinks a replaced callee', () => {
        const state = cpu();
        const target = 0x400;
        const call = 0x0c000000 | (target >>> 2);
        [call, add, 0x02200008, 0].forEach((word, i) => state.memory.sw(entry + i * 4, word));
        state.setGPR(17, CpuSpecialAddresses.EXIT_INTERRUPT);
        state.memory.sw(target, ret);
        state.memory.sw(target + 4, add);

        let wrapperCalls = 0;
        for (const block of [state.getFunction(entry), state.getFunction(target)]) {
            const execute = block.execute.bind(block);
            block.execute = (...args) => { wrapperCalls++; execute(...args); };
        }
        CpuExecutor.executeAtPC(state);
        state.setPC(entry);
        CpuExecutor.executeAtPC(state);
        assert.equal(state.getGPR(1), 4);
        state.memory.sw(target + 4, add + 1);
        state.icache.invalidateRange(target, target + 8);
        state.setPC(entry);
        CpuExecutor.executeAtPC(state);
        assert.equal(state.getGPR(1), 7);
        assert.equal(wrapperCalls, 0);
    });

    it('reuses linked conditional exits after invalidating the destination', () => {
        const state = cpu();
        const target = 0x4000;
        state.memory.sw(entry, 0x10400000 | ((target - entry - 4) >> 2));
        state.memory.sw(entry + 4, add);
        state.memory.sw(entry + 8, ret);
        state.memory.sw(entry + 12, 0);
        state.memory.sw(target, ret);
        state.memory.sw(target + 4, add);
        let lookups = 0;
        const getFunction = state.getFunction.bind(state);
        state.getFunction = pc => {
            if (pc === target) lookups++;
            return getFunction(pc);
        };
        CpuExecutor.executeAtPC(state);
        assert.equal(state.getGPR(1), 2);
        state.memory.sw(target + 4, add + 1);
        state.icache.invalidateRange(target, target + 8);
        state.setPC(entry);
        CpuExecutor.executeAtPC(state);
        assert.equal(state.getGPR(1), 5);
        assert.equal(lookups, 0);
    });

    it('keeps a reachable loop tail directly after a return in the compiled region', () => {
        const state = cpu();
        const tail = entry + 20;
        const words = [
            0x2442ffff, 0x54400003, 0x24630001, // decrement v0 / bnel v0, zero, tail / increment v1
            ret, 0x24840001,                    // jr ra / increment a0
            0x08000000 | (entry >>> 2), 0x24a50001, // j entry / increment a1
        ];
        words.forEach((word, i) => state.memory.sw(entry + i * 4, word));
        const region = state.getFunction(entry);
        state.setGPR(2, 4);
        region.execute(state);
        assert.equal(state.PC, CpuSpecialAddresses.EXIT_INTERRUPT);
        assert.equal(state.getGPR(2), 0);
        assert.equal(state.getGPR(3), 3);
        assert.equal(state.getGPR(4), 1);
        assert.equal(state.getGPR(5), 3);

        state.memory.sw(tail, ret);
        state.icache.invalidateRange(tail, tail + 4);
        state.setPC(entry);
        state.setGPR(2, 4);
        region.execute(state);
        assert.equal(state.PC, CpuSpecialAddresses.EXIT_INTERRUPT);
        assert.equal(state.getGPR(2), 3);
        assert.equal(state.getGPR(4), 1);
        assert.equal(state.getGPR(5), 4);
    });

    it('keeps a short loop local after resuming for the first time at the back edge', () => {
        const state = cpu();
        state.memory.sw(entry, 0x2421ffff); // addiu r1, r1, -1
        state.memory.sw(entry + 4, 0x1420fffe); // bne r1, zero, entry
        state.memory.sw(entry + 8, 0x24420001); // addiu r2, r2, 1
        state.memory.sw(entry + 12, ret);
        state.memory.sw(entry + 16, 0);
        state.setGPR(1, 10);
        state.setPC(entry + 4);
        state.getFunction(entry + 4).execute(state);
        assert.equal(state.PC, entry);
        state.getFunction(entry).execute(state);
        assert.equal(state.PC, CpuSpecialAddresses.EXIT_INTERRUPT);
        assert.equal(state.getGPR(1), 0);
        assert.equal(state.getGPR(2), 11);
    });

    it('continues a short direct call locally unless a timer or invalidation intervenes', () => {
        const base = Memory.MAIN_OFFSET, callee = base + 0x400;
        const memory = new TestMemory(base + 4096 + 4);
        const state = new CpuState(memory, new SyscallManager({}), new CpuConfig());
        const clock = new KernelClock(() => {});
        Object.defineProperty(state, 'kernelClock', {value: clock});
        state.executionDeadline = Number.MAX_VALUE;
        const call = (0x0c000000 | (callee >>> 2));
        const inc = 0x26100001; // addiu s0, s0, 1
        [call, inc, inc, 0x02200008, inc].forEach((word, i) => memory.sw(base + i * 4, word));
        [inc, ret, inc].forEach((word, i) => memory.sw(callee + i * 4, word));
        state.setGPR(17, CpuSpecialAddresses.EXIT_INTERRUPT);
        const region = state.getFunction(base);
        state.setPC(base);
        region.execute(state);
        assert.equal(state.PC, CpuSpecialAddresses.EXIT_INTERRUPT);
        assert.equal(state.getGPR(16), 5);
        assert.equal(clock.microseconds * 222, 8);

        state.setPC(base);
        clock.schedule(5 / 222, () => {});
        try {
            region.execute(state);
            throw new Error('Expected to yield at the call return');
        } catch (error) {
            if (!CpuBreakException.is(error)) throw error;
        }
        assert.equal(state.PC, base + 8);
        assert.equal(state.getGPR(16), 8);
        assert.ok(clock.runDue());

        // The same callee now replaces the caller's first instruction after the call.
        memory.sw(callee + 8, 0x0000000c);
        state.icache.invalidateRange(callee, callee + 12);
        state.syscallManager.call = () => {
            memory.sw(base + 8, inc + 2);
            state.icache.invalidateRange(base + 8, base + 12);
        };
        state.setPC(base);
        region.execute(state);
        assert.equal(state.PC, base + 8);
        assert.equal(state.getGPR(16), 10);
        CpuExecutor.executeAtPC(state);
        assert.equal(state.getGPR(16), 14);
    });

    it('compiles a suspended call continuation only when the guest resumes', () => {
        const state = cpu();
        const callee = 0x200;
        state.memory.sw(entry, 0x0c000000 | (callee >> 2)); // jal callee
        state.memory.sw(entry + 4, 0x26100001); // addiu s0, s0, 1
        state.memory.sw(entry + 8, 0x02200008); // jr s1
        state.memory.sw(entry + 12, 0x26100002); // addiu s0, s0, 2
        state.memory.sw(callee, ret);
        state.memory.sw(callee + 4, 0x0000000c); // syscall 0
        state.syscallManager.call = () => state.throwEndCycles();
        state.setGPR(17, CpuSpecialAddresses.EXIT_INTERRUPT);
        const generator = state.icache.functionGenerator;
        assert.equal(generator.getFunctionInfo(entry, 0).max, entry + 4);
        for (let run = 1; run <= 2; run++) {
            state.setPC(entry);
            try {
                CpuExecutor.executeAtPC(state);
                throw new Error('Expected the syscall to suspend the guest');
            } catch (error) {
                if (!CpuBreakException.is(error)) throw error;
            }
            assert.equal(state.PC, entry + 8);
            assert.equal(state.getGPR(16), run * 3 - 2);
            CpuExecutor.executeAtPC(state);
            assert.equal(state.getGPR(16), run * 3);
            assert.equal(state.config.compilation.javascript.count, 4);
        }
    });

    it('follows a direct call through external tail jumps until its return address', () => {
        const state = cpu();
        const clock = new KernelClock(() => {});
        let clockReads = 0;
        Object.defineProperty(state, 'kernelClock', {get: () => { clockReads++; return clock; }});
        const callee = entry + 0x1000, trampoline = callee + 0x1000, body = trampoline + 0x1000;
        const jump = (opcode: number, address: number) => (opcode << 26) | (address >>> 2);
        state.memory.sw(entry, jump(3, callee));
        state.memory.sw(entry + 4, add);
        state.memory.sw(callee, jump(2, trampoline));
        state.memory.sw(callee + 4, add);
        state.memory.sw(trampoline, jump(2, body));
        state.memory.sw(trampoline + 4, add);
        state.memory.sw(body, ret);
        state.memory.sw(body + 4, add);
        state.getFunction(entry).execute(state);
        assert.equal(state.PC, entry + 8);
        assert.equal(state.getGPR(1), 4);
        assert.equal(clock.microseconds * 222, 8);
        assert.equal(clockReads, 1);
    });

    it('reuses the guest clock when the executor dispatches another compiled region', () => {
        const state = cpu();
        const clock = new KernelClock(() => {});
        let clockReads = 0;
        Object.defineProperty(state, 'kernelClock', {get: () => { clockReads++; return clock; }});
        const target = 0x400;
        state.memory.sw(entry, 0x08000000 | (target >>> 2)); // j target
        state.memory.sw(entry + 4, add);
        state.memory.sw(target, ret);
        state.memory.sw(target + 4, add);
        CpuExecutor.executeAtPC(state);
        assert.equal(state.getGPR(1), 2);
        assert.equal(clock.microseconds * 222, 4);
        // The executor reads the clock once, and the exit handler checks it again.
        assert.equal(clockReads, 2);
    });

    it('hands off after two local back edges and falls through a conditional call', () => {
        const state = cpu();
        const words = [
            0x1420ffff, 0x24420001, // bne r1, zero, self / addiu r2, r2, 1
            0x1420ffff, 0x24420001, // same, both branches fall through
            0x04300004, 0x24420001, // bltzal r1, target / addiu r2, r2, 1
            0x02200008, 0,          // jr s1 / nop
        ];
        words.forEach((word, i) => state.memory.sw(entry + i * 4, word));
        state.setGPR(17, CpuSpecialAddresses.EXIT_INTERRUPT);
        state.getFunction(entry).execute(state);
        assert.equal(state.PC, entry + 16);
        state.getFunction(state.PC).execute(state);
        assert.equal(state.PC, entry + 24);
        assert.equal(state.getGPR(2), 3);
    });

    it('enters a return delay slot locally without performing the return', () => {
        const state = cpu();
        state.memory.sw(entry, 0x10200002); // beq r1, zero, entry + 12
        state.memory.sw(entry + 4, add);
        state.memory.sw(entry + 8, ret);
        state.memory.sw(entry + 12, add);
        const region = state.getFunction(entry);
        region.execute(state);
        assert.equal(state.PC, entry + 16);
        assert.equal(state.getGPR(1), 2);
        state.setPC(entry);
        region.execute(state);
        assert.equal(state.PC, CpuSpecialAddresses.EXIT_INTERRUPT);
        assert.equal(state.getGPR(1), 4);
    });

    it('keeps a branch and its delay instruction together at a region boundary', () => {
        const state = cpu();
        for (let pc = entry; pc < entry + 1024 * 4; pc += 4) state.memory.sw(pc, add);
        const boundary = state.icache.functionGenerator.getFunctionInfo(entry, 0).max + 4;
        state.memory.sw(boundary - 4, 0x14400002); // bne r2, zero, boundary + 8
        state.memory.sw(boundary, add);
        state.memory.sw(boundary + 4, add);
        state.memory.sw(boundary + 8, ret);
        state.memory.sw(boundary + 12, 0);
        for (const taken of [0, 1]) {
            state.setPC(entry);
            state.setGPR(1, 0);
            state.setGPR(2, taken);
            CpuExecutor.executeAtPC(state);
            assert.equal(state.getGPR(1), (boundary - entry) / 4 + 1 - taken);
        }
    });
});
