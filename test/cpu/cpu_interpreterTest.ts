

import {MipsAssembler} from "../../src/core/cpu/cpu_assembler";
import {getMemoryInstance, Memory, TestMemory} from "../../src/core/memory";
import {interpretCpuInstruction} from "../../src/core/cpu/cpu_interpreter";
import {CpuConfig, CpuState, SyscallManager} from "../../src/core/cpu/cpu_core";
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
