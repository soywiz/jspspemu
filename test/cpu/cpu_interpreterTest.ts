

import {MipsAssembler} from "../../src/core/cpu/cpu_assembler";
import {getMemoryInstance, Memory, TestMemory} from "../../src/core/memory";
import {interpretCpuInstruction} from "../../src/core/cpu/cpu_interpreter";
import {CpuConfig, CpuSpecialAddresses, CpuState, SyscallManager} from "../../src/core/cpu/cpu_core";
import {CpuExecutor} from "../../src/core/cpu/cpu_executor";
import {CpuBreakException} from "../../src/global/utils";
import {assert, before, after, it, describe} from "../@microtest";

describe("cpu_interpreter", () => {
    const mem = new TestMemory(1024)
    const syscalls = new SyscallManager({})
    let cpuConfig = new CpuConfig(true)
    let asm = new MipsAssembler();
    asm.assembleToMemory(mem, 0, ["addi r1, r0, 1000"])
    const state = new CpuState(mem, syscalls, cpuConfig)
    interpretCpuInstruction(state)
    assert.equal(state.getGPR(1), 1000)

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
})
