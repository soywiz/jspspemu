

import {MipsAssembler} from "../../src/core/cpu/cpu_assembler";
import {getMemoryInstance, Memory, TestMemory} from "../../src/core/memory";
import {interpretCpuInstruction} from "../../src/core/cpu/cpu_interpreter";
import {Instructions} from "../../src/core/cpu/cpu_instructions";
import {CpuConfig, CpuSpecialAddresses, CpuState, createNativeFunction, SyscallManager, VCondition, VFPU_CTRL} from "../../src/core/cpu/cpu_core";
import {CpuExecutor} from "../../src/core/cpu/cpu_executor";
import {GuestDebugger} from "../../src/core/cpu/guest_debugger";
import {getMatrixRegs, getVectorRegs, VectorSize, VfpuCompareOperation, VfpuMathOperation, VfpuPackOperation} from "../../src/core/cpu/cpu_vfpu";
import {CpuBreakException} from "../../src/global/utils";
import {Int32} from "../../src/global/struct";
import {KernelClock} from "../../src/hle/manager/kernelclock";
import {assert, before, after, it, describe, Object_definePropertyTemporarilly} from "../@microtest";

describe("cpu_interpreter", () => {
    const mem = new TestMemory(1024)
    const syscalls = new SyscallManager({})
    let cpuConfig = new CpuConfig(true)
    let asm = new MipsAssembler();
    asm.assembleToMemory(mem, 0, ["addi r1, r0, 1000"])
    const state = new CpuState(mem, syscalls, cpuConfig)
    interpretCpuInstruction(state)
    assert.equal(state.getGPR(1), 1000)

    for (const backend of ['interpreter', 'javascript', 'wasm'] as const) {
        it('stops and steps through a guest breakpoint in a delay slot on ' + backend, () => {
            const memory = new TestMemory(1024);
            const config = new CpuConfig();
            config.backend = backend;
            const state = new CpuState(memory, new SyscallManager({}), config);
            asm.assembleToMemory(memory, 4, ['beq r0, r0, target', 'addi r1, r0, 7', 'addi r1, r0, 9', 'target:', 'addi r1, r0, 11']);
            state.PC = 4;
            const pcs: number[] = [];
            const debug = state.icache.guestDebugger = new GuestDebugger(hit => pcs.push(hit.pc));
            debug.breakpoints([8]);
            CpuExecutor.executeAtPC(state);
            assert.equal(pcs.join(','), '8');
            assert.equal(state.getGPR(1), 0);
            assert.equal(debug.breakpoints().hit?.inDelaySlot, true);
            debug.step();
            debug.resume();
            CpuExecutor.executeAtPC(state);
            assert.equal(pcs.join(','), '8,16');
            assert.equal(state.getGPR(1), 7);
        });
    }

    it('dispatches the same instruction as the shared decoder for each primary opcode', () => {
        const instructions = Instructions.instance;
        const words: number[] = [];
        let word = 0, handled = '';
        const trace = {
            PC: 0x08804000, IDATA: 0,
            fetchCpuInstruction: () => word,
            int_reserved: () => { handled = 'reserved'; },
            int_unknown: (method: string) => { handled = method.slice(4); },
        };
        for (const {name, vm} of instructions.instructions) {
            assert.equal(vm.mask >>> 26, 63, name);
            Object.assign(trace, {[`int_${name}`]: () => { handled = name; }});
            words.push(vm.value, vm.value | ~vm.mask);
        }
        let bits = 1;
        for (let i = 0; i < 4096; i++) {
            bits = Math.imul(bits, 1664525) + 1013904223 | 0;
            words.push(bits);
        }
        for (word of words) {
            handled = '';
            interpretCpuInstruction(trace as unknown as CpuState);
            const expected = instructions.decodeForExecution(word).name;
            assert.equal(handled, expected, (word >>> 0).toString(16));
            assert.equal(trace.IDATA, word);
        }
    });

    it('accesses scalar operands directly while preserving delay slots, r0 and memory reads', () => {
        const memory = new TestMemory(1024);
        asm.assembleToMemory(memory, 4, [
            'addiu r31, r0, 132', 'lw r30, -4(r31)', 'addiu r30, r30, 1',
            'beq r0, r0, target', 'addu r0, r30, r30', 'addiu r30, r0, 0',
            'target:', 'sw r30, -8(r31)', 'lw r0, -4(r31)',
        ]);
        memory.sw(128, 0x7fffffff);
        const state = new CpuState(memory, syscalls, new CpuConfig(true));
        state.setPC(4);
        const readWord = memory.lw.bind(memory);
        let dataReads = 0;
        memory.lw = address => {
            if (address === 128) dataReads++;
            return readWord(address);
        };
        const readRegister = state.getGPR.bind(state), writeRegister = state.setGPR.bind(state);
        let genericAccesses = 0;
        state.getGPR = register => { genericAccesses++; return readRegister(register); };
        state.setGPR = (register, value) => { genericAccesses++; writeRegister(register, value); };

        for (let i = 0; i < 7; i++) interpretCpuInstruction(state);

        assert.equal(state.PC, 36);
        assert.equal(readRegister(0), 0);
        assert.equal(readRegister(30), -0x80000000);
        assert.equal(memory.lw(124), -0x80000000);
        assert.equal(dataReads, 2);
        assert.equal(genericAccesses, 0);
    });

    it('skips idle cycle boundary checks while preserving timers and compare hazards', () => {
        const state = new CpuState(new TestMemory(1024), new SyscallManager({}), new CpuConfig(true));
        const clock = new KernelClock(() => {});
        Object.defineProperty(state, 'kernelClock', {value: clock});
        state.executionDeadline = Number.MAX_VALUE;
        state.IC = 1;
        const boundary = state.checkCycleBoundary.bind(state);
        const checks: boolean[] = [];
        state.checkCycleBoundary = timerDue => { checks.push(timerDue); boundary(timerDue); };

        let fired = false;
        clock.schedule(1, () => { fired = true; });
        state.checkCycles(1);
        assert.equal(checks.length, 0);
        let yielded = false;
        try {
            state.checkCycles(221);
        } catch (error) {
            if (!CpuBreakException.is(error)) throw error;
            yielded = true;
        }
        assert.ok(yielded);
        assert.equal(checks.join(','), 'true');
        assert.equal(clock.microseconds, 1);
        assert.ok(clock.runDue());
        assert.ok(fired);

        state.executionDeadline = Infinity;
        state.compareFpu(1, 2, 4, 0x1000);
        state.PC = 0x1008;
        state.checkCycles(1);
        assert.equal(checks.join(','), 'true,false');
        assert.ok(state.readFpuBranchCondition(0x1004));
    });

    it('only allows host pauses outside interrupt and inline register scopes', () => {
        const state = new CpuState(new TestMemory(1024), new SyscallManager({}), new CpuConfig(true));
        assert.ok(!state.canPauseForHost);
        state.executionDeadline = 10;
        assert.ok(state.canPauseForHost);
        state.insideInterrupt = true;
        assert.ok(!state.canPauseForHost);
        state.insideInterrupt = false;
        state.preserveRegisters(() => {
            assert.ok(!state.canPauseForHost);
            state.preserveRegisters(() => assert.ok(!state.canPauseForHost));
            assert.ok(!state.canPauseForHost);
        });
        assert.ok(state.canPauseForHost);
    });

    it('reads additional syscall arguments from consecutive stack words', () => {
        const memory = new TestMemory(1024);
        const state = new CpuState(memory, new SyscallManager({}), new CpuConfig(true));
        for (let index = 0; index < 8; index++) state.setGPR(4 + index, index + 1);
        state.SP = 0x100;
        memory.sw(state.SP, 9);
        memory.sw(state.SP + 4, 10);
        let received: number[] = [];
        const syscall = createNativeFunction(0, 150, undefined, Array(10).fill(Int32), undefined,
            (...args: number[]) => { received = args; });
        syscall.call({}, state);
        assert.equal(received.join(','), '1,2,3,4,5,6,7,8,9,10');
    });

    it('loads signed VFPU immediates and consumes the destination prefix', () => {
        const memory = new TestMemory(1024);
        const register = 43;
        const instruction = 0xdf000000 | (register << 16) | 0x8001; // viim S231, -32767
        memory.sw(0, instruction);
        memory.sw(4, instruction);
        const state = new CpuState(memory, new SyscallManager({}), new CpuConfig(true));
        state.vfpr[register] = 42;
        state.setVpfxd(1 << 8);

        interpretCpuInstruction(state);
        assert.equal(state.vfpr[register], 42);
        interpretCpuInstruction(state);
        assert.equal(state.vfpr[register], -32767);
        assert.equal(state.PC, 8);
    });

    it('draws a VFPU random vector without allocating RCX views and masks only the final lane', () => {
        const state = new CpuState(new TestMemory(1024), new SyscallManager({}), new CpuConfig(true));
        state.vfpr_i[0] = 1;
        state.seedVfpuRandom(0);
        const regs = getVectorRegs(0x20, VectorSize.Quad);
        state.vfpr_i[regs[3]] = 42;
        state.setVpfxd(1 << 8);
        let views = 0;
        const subarray = state.vfprc.subarray.bind(state.vfprc);
        Object_definePropertyTemporarilly(state.vfprc, 'subarray', {
            configurable: true, value: (start: number, end: number) => { views++; return subarray(start, end); },
        }, () => state.generateVfpuRandom(0x20, VectorSize.Quad, 0));
        // cpu/vfpu/vrnd, seed 1. Masked lanes still advance the generator.
        assert.equal(regs.map(r => state.vfpr_i[r]).join(), [0x4068a3e1, 0x6125e0a7, 0x20618a01, 42].join());
        assert.equal(state.vfprc.slice(VFPU_CTRL.RCX0).join(),
            [0x3f800a5d, 0x3f80994f, 0x3f800016, 0x3f800035, 0x3f802e13, 0x3f801255, 0x3f800000, 0x3f800000].join());
        state.generateVfpuRandom(0x20, VectorSize.Quad, 0x3f800000);
        assert.equal(regs.map(r => state.vfpr_i[r]).join(), [0x3fd08434, 0x3fc5605c, 0x3fbbf1b8, 0x3f9c1dcb].join());
        assert.equal(views, 0);
    });

    it('applies and consumes color conversion prefixes before overwriting the input pair', () => {
        const memory = new TestMemory(1024);
        const state = new CpuState(memory, new SyscallManager({}), new CpuConfig(true));
        memory.sw(0, 0xd0598080); // vt4444.q C000, C000
        state.vfpr_i[0] = 123;
        state.vfpr_i[32] = 456;
        state.vfpr_i[64] = 0x76543210;
        state.vfpr_i[96] = 0xfedcba98;
        state.setVpfxs(0x1b); // wzyx
        state.setVpfxt(0);
        state.setVpfxd(1 << 9);
        interpretCpuInstruction(state);
        assert.equal(state.vfpr_i[0], 0x7531fdb9);
        assert.equal(state.vfpr_i[32], 456);
        assert.equal(state.readVfpuControl(VFPU_CTRL.SPREFIX), 0xe4);
        assert.equal(state.readVfpuControl(VFPU_CTRL.TPREFIX), 0xe4);
        assert.equal(state.readVfpuControl(VFPU_CTRL.DPREFIX), 0);
        assert.equal(state.PC, 4);
    });

    it('evaluates the VFPU reciprocal, division, subtraction and constants used by Cube', () => {
        const memory = new TestMemory(1024);
        memory.sw(0, 0xd0100103); // vrcp.s S030, S010
        memory.sw(4, 0x63820104); // vdiv.s S100, S010, S020
        memory.sw(8, 0x60820105); // vsub.s S110, S010, S020
        memory.sw(12, 0xd0690086); // vcst.p C120, VFPU_PI
        const state = new CpuState(memory, new SyscallManager({}), new CpuConfig(true));
        state.vfpr[1] = 4;
        state.vfpr[2] = 2;

        for (let instruction = 0; instruction < 4; instruction++) interpretCpuInstruction(state);

        assert.equal(state.vfpr[3], 0.25);
        assert.equal(state.vfpr[4], 2);
        assert.equal(state.vfpr[5], 2);
        assert.equal(state.vfpr[6], Math.fround(Math.PI));
        assert.equal(state.vfpr[38], Math.fround(Math.PI));
    });

    it('reuses VFPU scratch lanes without leaking earlier vector values or overwriting aliased inputs', () => {
        const state = new CpuState(new TestMemory(1024), new SyscallManager({}), new CpuConfig(true));
        const s = getVectorRegs(0, VectorSize.Quad), t = getVectorRegs(1, VectorSize.Quad);
        [2, 4, Infinity, 4].forEach((value, lane) => state.vfpr[s[lane]] = value);
        [1, 2, 3, 4].forEach((value, lane) => state.vfpr[t[lane]] = value);
        state.vfpuDot(2, 0, 1, VectorSize.Quad, false);
        assert.equal(state.vfpr[2], Infinity);
        state.setVpfxs(0xe1); // Swap the first two source lanes.
        state.vfpuAddSubtract(0, 0, 1, VectorSize.Pair, true);
        assert.equal(state.vfpr[s[0]], 3);
        assert.equal(state.vfpr[s[1]], 0);
        state.vfpuDot(2, 0, 1, VectorSize.Pair, false);
        assert.equal(state.vfpr[2], 3);
        state.vfpr_i[s[0]] = 0x80000001;
        state.vfpr_i[t[0]] = 0x80000000;
        state.vfpr[s[1]] = Infinity;
        state.vfpr[t[1]] = -Infinity;
        state.vfpuAddSubtract(0, 0, 1, VectorSize.Pair, false);
        assert.equal(state.vfpr_i[s[0]] >>> 0, 0x80000000);
        assert.equal(state.vfpr_i[s[1]], 0x7f800001);
    });

    it('compares against zero and sums overlapping VFPU lanes without allocating operand arrays', () => {
        const state = new CpuState(new TestMemory(1024), new SyscallManager({}), new CpuConfig());
        const run = (fast: boolean, size: VectorSize, op: VfpuCompareOperation, prefix: number) => {
            state.config.vfpuPrecision = fast ? 'fast' : 'accurate';
            state.vfpr.fill(0);
            state.vfpr.set([-1, -0, -Infinity, NaN, 2 ** -128, 5, 6, 7]);
            state.setVpfxt(prefix);
            // Write a column crossing the input row before summing that column in place.
            state.vfpuSetCompare(1, 0x20, 0x24, size, op);
            assert.equal(state.readVfpuControl(VFPU_CTRL.TPREFIX), 0xe4);
            const comparison = state.vfpr_i.slice().join();
            state.vfpuSum(1, 1, size, false);
            return comparison + '/' + state.vfpr_i[1];
        };
        for (const size of [VectorSize.Quad, VectorSize.Triple, VectorSize.Pair]) {
            for (const op of [VfpuCompareOperation.LessThan, VfpuCompareOperation.GreaterOrEqual, VfpuCompareOperation.ThreeWay]) {
                for (const prefix of [0xf000, 0xf055, 0x1b]) {
                    const expected = run(false, size, op, prefix);
                    Object_definePropertyTemporarilly(state, 'readVfpuBits', {
                        configurable: true, value: () => { throw new Error('Temporary VFPU operand array'); },
                    }, () => assert.equal(run(true, size, op, prefix), expected));
                }
            }
        }
        state.vfpr.set([1, 2, 3, 4]);
        state.vfpuSum(0, 0x20, VectorSize.Quad, true);
        assert.equal(state.vfpr[0], 2.5);
        state.vfpr.set([-1, 1, 2 ** -130, -0]);
        state.vfpuSum(0, 0x20, VectorSize.Quad, false);
        assert.equal(state.vfpr_i[0], 0);
    });

    it('executes unprefixed fast scalar arithmetic directly, including aliased high registers', () => {
        const state = new CpuState(new TestMemory(1024), new SyscallManager({}), new CpuConfig());
        const run = (fast: boolean) => {
            state.config.vfpuPrecision = fast ? 'fast' : 'accurate';
            const results: number[] = [];
            const values = [1.25, -2, 0.5, 0, -0, 2 ** -126, -(2 ** -130), Infinity, -Infinity, NaN];
            for (const a of values) for (const b of values) {
                for (const dest of [0x65, 0x3e]) for (const op of ['add', 'sub', 'mul', 'scale']) {
                    state.vfpr[0x65] = a;
                    state.vfpr[0x3e] = b;
                    if (op === 'mul' || op === 'scale') state.vfpuMultiply(dest, 0x65, 0x3e, VectorSize.Single, op === 'scale');
                    else state.vfpuAddSubtract(dest, 0x65, 0x3e, VectorSize.Single, op === 'sub');
                    results.push(state.vfpr_i[dest]);
                }
            }
            return results.join();
        };
        const expected = run(false);
        Object_definePropertyTemporarilly(state, 'directTargetSwizzle', {
            configurable: true, value: () => { throw new Error('Unprefixed scalars do not need a vector swizzle'); },
        }, () => assert.equal(run(true), expected));
        state.setVpfxd(0x100);
        state.vfpr[0x65] = 3;
        state.vfpuMultiply(0x65, 0x65, 0x65, VectorSize.Single, false);
        assert.equal(state.vfpr[0x65], 3);
        state.vfpuAddSubtract(0x65, 0x65, 0x65, VectorSize.Single, false);
        assert.equal(state.vfpr[0x65], 6);
    });

    it('reads valid T swizzles directly in fast arithmetic before writing overlapping lanes', () => {
        const state = new CpuState(new TestMemory(1024), new SyscallManager({}), new CpuConfig());
        const run = (fast: boolean, mask: number, op: string, size: VectorSize) => {
            state.config.vfpuPrecision = fast ? 'fast' : 'accurate';
            state.vfpr.set([1.5, -2, Infinity, -0, -3, 0.125, -Infinity, 2 ** -128]);
            state.setVpfxt(mask);
            // T is also the destination, so the last lane can still need the old first lane.
            if (op === 'mul') state.vfpuMultiply(0x24, 0x20, 0x24, size, false);
            else state.vfpuAddSubtract(0x24, 0x20, 0x24, size, op === 'sub');
            assert.equal(state.readVfpuControl(VFPU_CTRL.TPREFIX), 0xe4);
            return state.vfpr_i.slice(4, 8).join();
        };
        for (const size of [VectorSize.Pair, VectorSize.Triple, VectorSize.Quad]) {
            for (const op of ['add', 'sub', 'mul']) {
                const expected = Array.from({length: 256}, (_, mask) => run(false, mask, op, size));
                // Unused selectors can address any lane, including W on a triple.
                const lanes = Array.from({length: size}, (_, i) => i);
                const valid = (mask: number) => lanes.every(i => ((mask >>> (2 * i)) & 3) < size);
                Object_definePropertyTemporarilly(state['vpfxt'], 'transformValues', {
                    configurable: true, value: () => { throw new Error('Valid swizzles should read T directly'); },
                }, () => {
                    expected.forEach((value, mask) => {
                        if (valid(mask)) assert.equal(run(true, mask, op, size), value);
                    });
                });
                expected.forEach((value, mask) => {
                    if (!valid(mask)) assert.equal(run(true, mask, op, size), value);
                });
                for (const mask of [0x1e4, 0xf055, 0xf00e4]) assert.equal(run(true, mask, op, size), run(false, mask, op, size));
            }
        }
    });

    it('sets the inexact flag for nearest rounding and preserves sticky flags across exact operations', () => {
        const state = new CpuState(new TestMemory(1024), new SyscallManager({}), new CpuConfig(true));
        assert.equal(state.fpuAdd(1, 2 ** -24), 1);
        assert.equal(state.fcr31 & 0x1004, 0x1004);
        assert.equal(state.fpuMul(1, 2), 2);
        assert.equal(state.fcr31 & 0x1004, 4);
        assert.equal(state.fpuAdd(1, 2 ** -60), 1);
        assert.equal(state.fcr31 & 0x1004, 0x1004);
    });

    it('defaults to PSP dot rounding and switches to floating-point dot products when requested', () => {
        const config = new CpuConfig(true);
        const state = new CpuState(new TestMemory(1024), new SyscallManager({}), config);
        state.vfpr_i[0] = 0x3f800800;
        state.vfpr_i[1] = 0x3f800801;
        const dot = () => {
            state.vfpuDot(2, 0, 1, VectorSize.Single, false);
            return state.vfpr_i[2];
        };
        assert.equal(config.vfpuPrecision, 'accurate');
        assert.equal(dot(), 0x3f801001);
        config.vfpuPrecision = 'fast';
        assert.equal(dot(), 0x3f801002);
        config.vfpuPrecision = 'accurate';
        assert.equal(dot(), 0x3f801001);
        config.vfpuPrecision = 'fast';
        state.vfpr_i[0] = 0x7f800000;
        state.vfpr_i[1] = 0;
        assert.equal(dot(), 0x7f800001);
    });

    it('reads fast VDOT and VHDP operands directly with overlap, denormals and prefix fallbacks', () => {
        const config = new CpuConfig();
        config.vfpuPrecision = 'fast';
        const state = new CpuState(new TestMemory(1024), new SyscallManager({}), config);
        const quad = VectorSize.Quad;
        const s = getVectorRegs(0x20, quad), t = getVectorRegs(4, quad);
        const init = () => {
            s.forEach((reg, i) => state.vfpr[reg] = [2, 4, 6, 8][i]);
            t.forEach((reg, i) => state.vfpr[reg] = [3, 5, 7, 9][i]);
        };
        Object_definePropertyTemporarilly(state, 'readVfpuScratch', {
            configurable: true,
            value: () => { throw new Error('Ordinary fast dots should read float registers directly'); },
        }, () => {
            init();
            state.vfpuDot(s[3], 0x20, 4, quad, false);
            assert.equal(state.vfpr[s[3]], 140);
            state.vfpr[s[3]] = NaN; // VHDP replaces the last source lane with one.
            state.vfpuDot(t[3], 0x20, 4, quad, true);
            assert.equal(state.vfpr[t[3]], 77);
            state.vfpr_i[s[0]] = 0x007fffff;
            state.vfpr[t[0]] = 2 ** 127;
            state.vfpuDot(t[1], 0x20, 4, VectorSize.Pair, true);
            assert.equal(state.vfpr[t[1]], 5);
        });
        init();
        state.setVpfxs(0xe1);
        state.vfpuDot(8, 0x20, 4, VectorSize.Triple, true);
        assert.equal(state.vfpr[8], 29);
        state.setVpfxd(1 << 8);
        state.vfpuDot(8, 0x20, 4, quad, false);
        assert.equal(state.vfpr[8], 29);
        state.vfpuDot(8, 0x20, 4, VectorSize.Pair, false);
        assert.equal(state.vfpr[8], 26);
    });

    it('compares unprefixed VMIN and VMAX lanes directly, preserving overlap, ties and NaN bits', () => {
        const config = new CpuConfig();
        config.vfpuPrecision = 'fast';
        const state = new CpuState(new TestMemory(1024), new SyscallManager({}), config);
        const bits = state.vfpr_i;
        const source = [0x80000000, 0x7f800123, 0xbf800000, 0x007fffff];
        const target = [0x00000001, 0x7f800000, 0xc0000000, 0x80000000];
        Object_definePropertyTemporarilly(state['vpfxs'], 'transformValues', {
            configurable: true, value: () => { throw new Error('Unprefixed comparisons should read registers directly'); },
        }, () => {
            for (const size of [VectorSize.Single, VectorSize.Pair, VectorSize.Triple, VectorSize.Quad]) {
                for (const maximum of [false, true]) {
                    // Writing lane zero of C010 would overwrite lane one of R000.
                    getVectorRegs(0x20, size).forEach((r, i) => bits[r] = source[i]);
                    getVectorRegs(4, size).forEach((r, i) => bits[r] = target[i]);
                    state.vfpuMinMax(1, 0x20, 4, size, maximum);
                    const expected = maximum ? [1, source[1], source[2], target[3]] : target;
                    getVectorRegs(1, size).forEach((r, i) => assert.equal(bits[r] >>> 0, expected[i]));
                }
            }
        });
        state.vfpr.set([1, 2, 3, 4]);
        state.setVpfxs(0x1b);
        state.setVpfxd(1 << 8);
        state.vfpuMinMax(0x20, 0x20, 0x20, VectorSize.Quad, true);
        assert.equal(state.vfpr.slice(0, 4).join(), '1,3,3,4');
        assert.equal(state.vfprc[VFPU_CTRL.SPREFIX], 0xe4);
        assert.equal(state.vfprc[VFPU_CTRL.DPREFIX], 0);
    });

    it('compares scalar VFPU registers directly and preserves condition forwarding', () => {
        const state = new CpuState(new TestMemory(1024), new SyscallManager({}), new CpuConfig());
        const previous = 0x2a;
        const pc = 0x08800000;
        const compare = (condition: VCondition, fast: boolean) => {
            state.config.vfpuPrecision = fast ? 'fast' : 'accurate';
            state.vfprc[VFPU_CTRL.CC] = previous;
            state.vfpuCompareRegisters(condition, 97, 66, VectorSize.Single, pc);
            assert.equal(state.readVfpuControl(VFPU_CTRL.CC, pc + 4), previous);
            return state.readVfpuControl(VFPU_CTRL.CC, pc + 8);
        };
        for (const [left, right] of [[0x7f800123, 0x7f800000], [0x80000007, 0], [0xbf800000, 0x40000000]]) {
            state.vfpr_i[97] = left;
            state.vfpr_i[66] = right;
            for (let cond = 0; cond < 16; cond++) {
                const expected = compare(cond, false);
                Object_definePropertyTemporarilly(state, 'vector_vs', {configurable: true, get() {
                    throw new Error('Unprefixed scalar VCMP must not use vector scratch');
                }}, () => assert.equal(compare(cond, true), expected));
            }
        }
    });

    it('moves and packs fast vertex lanes directly without losing aliases or the source latch', () => {
        const config = new CpuConfig();
        config.vfpuPrecision = 'fast';
        const state = new CpuState(new TestMemory(1024), new SyscallManager({}), config);
        const quad = VectorSize.Quad;
        const bits = state.vfpr_i;
        Object_definePropertyTemporarilly(state, 'readVfpuScratch', {
            configurable: true, value: () => { throw new Error('Expected direct VFPU register access'); },
        }, () => {
            bits.set([0x80000007, 0x40000000, 0x7f800123, 0x01000000]);
            state.vfpuMove(1, 0x20, quad); // The first write overlaps the second source.
            assert.equal(bits[65], 0x7f800123);
            state.vfpuPackedConvert(8, 1, quad, VfpuPackOperation.IntToUnsignedByte);
            state.vfpuPackedConvert(97, 1, quad, VfpuPackOperation.IntToSignedByte);
            assert.equal(bits[8], 0x02ff8000);
            assert.equal(bits[97], 0x017f4080);

            bits.set([2, 4, 6, 8]);
            state.setVpfxs(0x39);
            state.vfpuScaledConvert(0x20, 0x20, quad, 1, -1);
            assert.equal(state.vfpr.slice(0, 4).join(), '2,3,4,1');
            bits.set([0x11111111, 0x22222222, 0x33333333, 0x44444444]);
            state.vfpuPackColors(2, 0x20, quad, 1);
            assert.equal(bits[2], 0x22221111);
            assert.equal(bits[34], 0x44443333);
        });
        state.setVpfxs(3); // Invalid W on a scalar replays the last move's first lane.
        state.vfpuPackedConvert(12, 0, VectorSize.Single, VfpuPackOperation.SignedShortToInt);
        assert.equal(bits[12], 7 << 16);
        assert.equal(bits[44] >>> 0, 0x80000000);
        state.setVpfxd(1 << 8);
        state.vfpuMove(12, 0, VectorSize.Single);
        assert.equal(bits[12], 7 << 16);
    });

    it('matches accurate in-place VI2F for every quad swizzle and consumes both source prefixes', () => {
        const state = new CpuState(new TestMemory(1024), new SyscallManager({}), new CpuConfig());
        const convert = (fast: boolean, mask: number) => {
            state.config.vfpuPrecision = fast ? 'fast' : 'accurate';
            state.vfpr_i.set([-2147483648, -32769, 0, 2147483647]);
            state.setVpfxs(mask);
            state.setVpfxt(0);
            state.vfpuScaledConvert(0x20, 0x20, VectorSize.Quad, mask & 31, -1);
            return [state.vfprc[VFPU_CTRL.SPREFIX], state.vfprc[VFPU_CTRL.TPREFIX], ...state.vfpr_i.slice(0, 4)].join();
        };
        for (let mask = 0; mask <= 0xff; mask++) assert.equal(convert(true, mask), convert(false, mask));
    });

    it('reuses VFPU lanes across overlapping moves, swizzled conversions and packed colors', () => {
        const config = new CpuConfig();
        config.vfpuPrecision = 'fast';
        const state = new CpuState(new TestMemory(1024), new SyscallManager({}), config);
        const quad = VectorSize.Quad;
        const s = getVectorRegs(0, quad), t = getVectorRegs(0x20, quad);
        Object_definePropertyTemporarilly(state, 'readVfpuBits', {
            configurable: true,
            value: () => { throw new Error('Moves, scaled converts and byte packing should reuse scratch lanes'); },
        }, () => {
            s.forEach((reg, i) => state.vfpr_i[reg] = (2 * i + 1) << 16);
            state.vfpuMove(0x20, 0, quad);
            state.setVpfxs(0x39);
            state.vfpuScaledConvert(0x20, 0x20, quad, 16, -1);
            assert.equal(t.map(reg => state.vfpr[reg]).join(','), '3,5,7,1');
            t.forEach((reg, i) => state.vfpr[reg] = [-1, 0.5, 1, NaN][i]);
            state.vfpuScaledConvert(0x20, 0x20, quad, 31, 0);
            state.vfpuPackedConvert(8, 0x20, quad, VfpuPackOperation.IntToUnsignedByte);
            assert.equal(state.vfpr_i[8] >>> 0, 0xffff8000);
            state.vfpuPackedConvert(0, 0x20, quad, VfpuPackOperation.IntToSignedByte);
            assert.equal(state.vfpr_i[0] >>> 0, 0x7f7f4080);
            state.setVpfxd(1 << 8);
            state.vfpuPackedConvert(8, 0x20, VectorSize.Pair, VfpuPackOperation.IntToSignedByte);
            assert.equal(state.vfpr_i[8] >>> 0, 0xffff8000);
            state.vfpuPackedConvert(8, 0x20, VectorSize.Pair, VfpuPackOperation.IntToSignedByte);
            assert.equal(state.vfpr_i[8], 0x407f);
        });
    });

    it('normalizes vectors without temporary reads while honoring conditional lanes and destination prefixes', () => {
        const config = new CpuConfig();
        config.vfpuPrecision = 'fast';
        const state = new CpuState(new TestMemory(1024), new SyscallManager({}), config);
        const s = getVectorRegs(0, VectorSize.Quad);
        s.forEach((reg, i) => state.vfpr[reg] = [4, -3, 1, 8][i]);
        state.vfpr[1] = 4;
        Object_definePropertyTemporarilly(state, 'readVfpuBits', {
            configurable: true,
            value: () => { throw new Error('Normalizing a vector should reuse scratch lanes'); },
        }, () => {
            state.initVfpuVector(33, VectorSize.Single, 0);
            state.vfpuUnaryMath(1, 1, VectorSize.Single, VfpuMathOperation.ReciprocalSqrt);
            state.writeVfpuControl(VFPU_CTRL.CC, 0);
            state.vcmovtf(0, true, 1, 33, VectorSize.Single);
            assert.equal(state.vfpr[1], 0.5);
            state.setVpfxd(0x83f); // Clamp xyz to [-1, 1] and mask w.
            state.vfpuMultiply(0, 0, 1, VectorSize.Quad, true);
            assert.equal(s.map(reg => state.vfpr[reg]).join(','), '1,-1,0.5,8');
            state.writeVfpuControl(VFPU_CTRL.CC, 5);
            state.setVpfxt(0xe1);
            state.initVfpuVector(4, VectorSize.Quad, 0x55);
            assert.equal(state.readVfpuControl(VFPU_CTRL.TPREFIX), 0xe4);
            state.setVpfxt(0xe1);
            state.vcmovtf(6, false, 0, 4, VectorSize.Quad);
            assert.equal(s.map(reg => state.vfpr[reg]).join(','), '-1,1,0.5,1');
        });
    });

    it('compares unprefixed vector registers directly while preserving CC and its read delay', () => {
        const config = new CpuConfig();
        const state = new CpuState(new TestMemory(1024), new SyscallManager({}), config);
        const pc = 0x100;
        const compare = (cond: VCondition, size: VectorSize) => {
            const source = getVectorRegs(0, size), target = getVectorRegs(4, size);
            source.forEach((reg, lane) => state.vfpr_i[reg] = [1, 0x7f800001, 0xff800000, 0x3f800000][lane]);
            target.forEach((reg, lane) => state.vfpr_i[reg] = [0x80000000, 0x3f800000, 0xff800000, 0x40000000][lane]);
            state.writeVfpuControl(VFPU_CTRL.CC, 0x23);
            state.vfpuCompareRegisters(cond, 0, 4, size, pc);
            return [state.readVfpuControl(VFPU_CTRL.CC, pc + 4), state.readVfpuControl(VFPU_CTRL.CC, pc + 8)];
        };
        for (const size of [VectorSize.Pair, VectorSize.Triple, VectorSize.Quad]) {
            for (let cond = VCondition.FL; cond <= VCondition.NS; cond++) {
                config.vfpuPrecision = 'accurate';
                const expected = compare(cond, size);
                assert.equal(expected[0], 0x23);
                config.vfpuPrecision = 'fast';
                Object_definePropertyTemporarilly(state, 'compareVfpuLanes', {
                    configurable: true,
                    value: () => { throw new Error('Unprefixed comparisons should read the register file directly'); },
                }, () => assert.equal(compare(cond, size).join(), expected.join()));
            }
        }
    });

    it('transforms four lanes without intermediate stores and retries exceptional aliased results', () => {
        const config = new CpuConfig();
        const state = new CpuState(new TestMemory(1024), new SyscallManager({}), config);
        const matrix = getMatrixRegs(0x20, VectorSize.Quad), input = getVectorRegs(4, VectorSize.Quad);
        const transform = (precision: 'fast' | 'accurate', destination: number, last: number) => {
            config.vfpuPrecision = precision;
            matrix.forEach((reg, i) => { state.vfpr[reg] = i + 1; });
            state.vfpr[matrix[15]] = last;
            input.forEach((reg, lane) => { state.vfpr[reg] = [1, -2, 3, 0][lane]; });
            state.vfpuTransformVector(destination, 0x20, 4, VectorSize.Quad, VectorSize.Quad);
            return getVectorRegs(destination, VectorSize.Quad).map(reg => state.vfpr_i[reg] >>> 0);
        };
        for (const destination of [4, 0]) {
            for (const last of [16, Infinity]) {
                const expected = transform('accurate', destination, last);
                if (last === Infinity) assert.equal(expected[3], 0x7f800001);
                Object_definePropertyTemporarilly(state, 'tryFastMatrixProduct', {
                    configurable: true,
                    value: () => { throw new Error('A full quad transform should use the dedicated dot products'); },
                }, () => assert.equal(transform('fast', destination, last).join(), expected.join()));
            }
        }
    });

    it('uses the fast matrix path with aliased registers and honors prefixes and exceptional values', () => {
        const config = new CpuConfig();
        const state = new CpuState(new TestMemory(1024), new SyscallManager({}), config);
        const rows = getMatrixRegs(0x20, VectorSize.Quad);
        const target = getMatrixRegs(0x04, VectorSize.Quad);
        const run = (precision: 'fast' | 'accurate', prefix?: number) => {
            config.vfpuPrecision = precision;
            rows.forEach((reg, i) => { state.vfpr[reg] = i + 1; });
            target.forEach((reg, i) => { state.vfpr[reg] = i % 5 === 0 ? 2 : 0; });
            if (prefix !== undefined) state.setVpfxd(prefix);
            state.vfpuMatrixMultiply(0x20, 0x20, 0x04, VectorSize.Quad);
            return rows.map(reg => state.vfpr[reg]).join(',');
        };
        Object_definePropertyTemporarilly(state, 'readVfpuMatrix', {
            configurable: true,
            value: () => { throw new Error('Unprefixed fast multiplication should not allocate matrix rows'); },
        }, () => {
            assert.equal(run('fast'), '2,10,18,26,4,12,20,28,6,14,22,30,8,16,24,32');
        });
        assert.equal(run('fast'), run('accurate'));
        assert.equal(run('fast', 1 << 8), run('accurate', 1 << 8));

        config.vfpuPrecision = 'fast';
        rows.forEach((reg, i) => { state.vfpr[reg] = i + 1; });
        const vector = getVectorRegs(4, VectorSize.Quad);
        vector.forEach((reg, i) => { state.vfpr[reg] = i + 1; });
        state.vfpuTransformVector(4, 0x20, 4, VectorSize.Quad, VectorSize.Triple);
        assert.equal(vector.map(reg => state.vfpr[reg]).join(','), '18,46,74,102');

        state.vfpr[rows[0]] = Infinity;
        state.vfpr[vector[0]] = 0;
        state.vfpuTransformVector(4, 0x20, 4, VectorSize.Quad, VectorSize.Quad);
        assert.equal(state.vfpr_i[vector[0]], 0x7f800001);
    });

    it('scales VFPU matrices without allocating rows when prefixes are clear', () => {
        const config = new CpuConfig();
        const state = new CpuState(new TestMemory(1024), new SyscallManager({}), config);
        const run = (precision: 'accurate' | 'fast', size: VectorSize, prefixed = false) => {
            config.vfpuPrecision = precision;
            const source = getMatrixRegs(0, size);
            const words = [0x80000000, 0x7f800000, 0xffc00042, 0x00800000, 0x7f7fffff, 0x00000001];
            state.vfpr.fill(1);
            source.forEach((reg, index) => { state.vfpr_i[reg] = words[index % words.length]; });
            // This scalar is shared with both the source and its transposed destination.
            state.vfpr[0] = 0.5;
            if (prefixed) {
                state.setVpfxs(0xe1);
                state.setVpfxt(0x55 | 0x1000);
                state.setVpfxd(0x101);
            }
            state.vfpuMatrixScale(0x20, 0, 0, size);
            assert.equal(state.hasVfpuPrefix, false);
            return state.vfpr_i.slice();
        };
        for (const size of [VectorSize.Pair, VectorSize.Triple, VectorSize.Quad]) {
            const expected = run('accurate', size);
            Object_definePropertyTemporarilly(state, 'readVfpuMatrix', {
                configurable: true,
                value: () => { throw new Error('Unprefixed fast scaling should not allocate matrix rows'); },
            }, () => assert.equal(run('fast', size).join(), expected.join()));
            assert.equal(run('fast', size, true).join(), run('accurate', size, true).join());
        }
    });

    it('uses reusable scratch for precise VFPU matrices with active prefixes', () => {
        const state = new CpuState(new TestMemory(1024), new SyscallManager({}), new CpuConfig());
        const size = VectorSize.Pair, regs = getMatrixRegs(0, size);
        const run = () => {
            state.initVfpuMatrix(0, size, 0x3f800000, 0);
            state.initVfpuMatrix(4, size, 0x3f800000, 0);
            state.vfpr[8] = 2;
            state.setVpfxs(0xe1); // Swaps the first two lanes of the final row.
            state.vfpuMatrixScale(0, 0, 8, size);
            state.vfpuMatrixMultiply(0, 0, 4, size);
            state.setVpfxd(1 << 8);
            state.vfpuMatrixMove(0, 0, size);
            state.vfpr[8] = 3;
            state.vfpr[40] = 5;
            state.vfpuTransformVector(8, 0, 8, size, size);
            assert.equal(state.hasVfpuPrefix, false);
        };
        const allocate = () => { throw new Error('VFPU instruction allocated a temporary array'); };
        Object_definePropertyTemporarilly(Array, 'from', {configurable: true, value: allocate}, () =>
            Object_definePropertyTemporarilly(Array.prototype, 'slice', {configurable: true, value: allocate}, () =>
                Object_definePropertyTemporarilly(Array.prototype, 'map', {configurable: true, value: allocate}, run)));
        assert.equal(regs.map(reg => state.vfpr[reg]).join(), '2,2,0,0');
        assert.equal(state.vfpr[8], 16);
        assert.equal(state.vfpr[40], 0);
    });

    it('reuses scratch in prefixed vector arithmetic with aliased registers', () => {
        const state = new CpuState(new TestMemory(1024), new SyscallManager({}), new CpuConfig());
        state.config.vfpuPrecision = 'accurate';
        const size = VectorSize.Pair, left = getVectorRegs(0, size), right = getVectorRegs(4, size);
        const regs = state.vfpr;
        regs[left[0]] = 2; regs[left[1]] = -4;
        regs[right[0]] = 8; regs[right[1]] = 2;
        const run = () => {
            state.setVpfxs(0xe1);
            state.setVpfxd(1 << 9);
            Object_definePropertyTemporarilly(state['vpfxs'], 'transformValues', {
                configurable: true, value: () => { throw new Error('Read the source swizzle directly from registers'); },
            }, () => state.vfpuMultiply(0, 0, 4, size, false));
            assert.equal(regs[left[0]], -32);
            assert.equal(regs[left[1]], -4);
            state.setVpfxt(0x1002); // Supplies 2 for the final component of VDIV.
            state.vfpuDivide(0, 0, 4, size);
            assert.equal(regs[left[0]], -4);
            assert.equal(regs[left[1]], -2);
            state.vfpuSign(0, 0, size, true);
            state.vfpuUnaryMath(0, 0, size, VfpuMathOperation.Reciprocal);
            assert.equal(regs[left[0]], 0.25);
            assert.equal(regs[left[1]], 0.5);
            state.vfpuMinMax(0, 0, 4, size, true);
            state.vfpuSaturate(0, 0, size, false);
            assert.equal(regs[left[0]], 1);
            assert.equal(regs[left[1]], 1);
            state.vfpuComplement(0, 0, size);
            state.vfpuSignum(0, 0, size);
            assert.equal(regs[left[0]], 0);
            assert.equal(regs[left[1]], 0);
            assert.equal(state.hasVfpuPrefix, false);
        };
        const allocate = () => { throw new Error('VFPU instruction allocated a temporary array'); };
        Object_definePropertyTemporarilly(Array.prototype, 'map', {configurable: true, value: allocate}, run);
    });

    it('reuses storage in quaternion multiplication and packed float conversion', () => {
        const state = new CpuState(new TestMemory(1024), new SyscallManager({}), new CpuConfig());
        const size = VectorSize.Quad, vector = getVectorRegs(0, size), identity = getVectorRegs(4, size);
        state.vfpr.fill(0);
        state.vfpr[vector[0]] = 1;
        state.vfpr[vector[1]] = -2;
        state.vfpr[vector[2]] = 0.5;
        state.vfpr[vector[3]] = -0;
        state.vfpr[identity[3]] = 1;
        const operations = () => {
            state.setVpfxd(1 << 8);
            state.vfpuQuaternionMultiply(0, 0, 4);
            assert.equal(state.hasVfpuPrefix, false);
            state.vfpuPackedConvert(0, 0, size, VfpuPackOperation.FloatToHalf);
            assert.equal(state.vfpr_i[vector[0]] >>> 0, 0xc0003c00);
            assert.equal(state.vfpr_i[vector[1]] >>> 0, 0x80003800);
            state.vfpuPackedConvert(0, 0, VectorSize.Pair, VfpuPackOperation.HalfToFloat);
        };
        const allocate = () => { throw new Error('VFPU instruction allocated a temporary array'); };
        Object_definePropertyTemporarilly(Array.prototype, 'map', {configurable: true, value: allocate}, () =>
            Object_definePropertyTemporarilly(Array.prototype, 'push', {configurable: true, value: allocate}, operations));
        assert.equal(vector.map(reg => state.vfpr_i[reg] >>> 0).join(), [0x3f800000, 0xc0000000, 0x3f000000, 0x80000000].join());
    });

    it('preserves matrix bits and multiply signs on the fast VFPU path', () => {
        const config = new CpuConfig();
        config.vfpuPrecision = 'fast';
        const state = new CpuState(new TestMemory(1024), new SyscallManager({}), config);
        const source = getMatrixRegs(0, VectorSize.Quad);
        const transposed = getMatrixRegs(0x20, VectorSize.Quad);
        const words = source.map((_, i) => 0x7f800001 + i);
        source.forEach((reg, i) => { state.vfpr_i[reg] = words[i]; });
        state.vfpuMatrixMove(0x20, 0, VectorSize.Quad);
        assert.equal(transposed.map(reg => state.vfpr_i[reg]).join(','), words.join(','));

        const vector = getVectorRegs(0, VectorSize.Pair);
        state.vfpr_i[vector[0]] = 0x80000001;
        state.vfpr[vector[1]] = 3;
        state.vfpr[4] = 2;
        state.vfpuMultiply(0, 0, 4, VectorSize.Pair, true);
        assert.equal(state.vfpr_i[vector[0]] >>> 0, 0x80000000);
        assert.equal(state.vfpr[vector[1]], 6);
    });

    it('yields and resumes a CPU-bound loop that performs no syscalls', () => {
        const memory = new TestMemory(1024);
        const entry = 0x100;
        memory.sw(entry, 0x2508ffff); // addiu t0, t0, -1
        memory.sw(entry + 4, 0x1500fffe); // bne t0, zero, entry
        memory.sw(entry + 8, 0); // nop
        memory.sw(entry + 12, 0x03e00008); // jr ra
        memory.sw(entry + 16, 0); // nop

        for (const interpreted of [true, false]) {
            const state = new CpuState(memory, new SyscallManager({}), new CpuConfig(interpreted));
            state.setPC(entry);
            state.RA = CpuSpecialAddresses.EXIT_INTERRUPT;
            state.setGPR(8, 20000);
            let yielded = false;
            try {
                CpuExecutor.executeAtPC(state, 0);
            } catch (error) {
                if (!CpuBreakException.is(error)) throw error;
                yielded = true;
            }
            assert.ok(yielded && state.getGPR(8) > 0 && state.getGPR(8) < 20000);
            CpuExecutor.executeAtPC(state);
            assert.equal(state.getGPR(8), 0);
        }
    });

    it('captures the aligned register-jump target before running the delay slot', () => {
        const memory = new TestMemory(1024);
        const entry = 0x100;
        memory.sw(entry, 0x03e00008); // jr ra
        memory.sw(entry + 4, 0x0000f821); // addu ra, r0, r0
        const target = 0x80000203;
        for (const interpreted of [true, false]) {
            const state = new CpuState(memory, new SyscallManager({}), new CpuConfig(interpreted));
            state.setPC(entry);
            state.RA = target;
            if (interpreted) {
                interpretCpuInstruction(state);
                interpretCpuInstruction(state);
            } else {
                state.getFunction(entry).execute(state);
            }
            assert.equal(state.PC >>> 0, (target & ~3) >>> 0);
            assert.equal(state.RA, 0);
        }
    });

    it('can enter a branch delay slot directly and executes it at most once per path', () => {
        const memory = new TestMemory(1024);
        const entry = 0x100;
        const program = [
            0x10200002, // beq r1, r0, slot
            0x24630001, // addiu r3, r3, 1
            0x10400002, // beq r2, r0, end (also tested as beql)
            0x24630002, // slot: addiu r3, r3, 2
            0x24630004, // addiu r3, r3, 4
            0x03e00008, // end: jr ra
            0x24630008, // addiu r3, r3, 8
        ];
        program.forEach((word, index) => memory.sw(entry + index * 4, word));

        for (const likely of [false, true]) {
            memory.sw(entry + 8, likely ? 0x50400002 : program[2]);
            for (const backend of ['interpreter', 'javascript', 'wasm'] as const) {
                const config = new CpuConfig();
                config.backend = backend;
                for (const [first, second, result] of [[0, 0, 15], [1, 0, 11], [1, 1, likely ? 13 : 15]]) {
                    const state = new CpuState(memory, new SyscallManager({}), config);
                    state.setPC(entry);
                    state.RA = CpuSpecialAddresses.EXIT_INTERRUPT;
                    state.setGPR(1, first);
                    state.setGPR(2, second);
                    CpuExecutor.executeAtPC(state);
                    assert.equal(state.getGPR(3), result);
                }
            }
        }
    });
})
