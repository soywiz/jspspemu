import {CpuConfig, CpuState, SyscallManager} from '../../src/core/cpu/cpu_core';
import {Memory, TestMemory} from '../../src/core/memory';
import {assert, describe, it} from '../@microtest';

describe('Wasm CPU loops', () => {
    it('matches the JS dynarec before and after asynchronous compilation', async () => {
        const memory = new TestMemory(1024);
        const entry = 0x100;
        const program = [
            0x24010005, // addiu r1, r0, 5
            0x24630001, // loop: addiu r3, r3, 1
            0xa0610000, // sb r1, 0(r3)
            0x1c20fffd, // bgtz r1, loop
            0x2421ffff, // delay slot: addiu r1, r1, -1
            0x03e00008, // jr ra
            0,
        ];
        program.forEach((word, index) => memory.sw(entry + index * 4, word));

        function execute(state: CpuState) {
            state.setPC(entry);
            state.setGPR(3, 0x200);
            state.RA = 0x300;
            memory.getPointerU8Array(0x201, 6).fill(0xff);
            state.getFunction(entry).execute(state);
            return [state.PC, state.getGPR(1), state.getGPR(3), ...memory.getPointerU8Array(0x201, 6)];
        }

        const syscalls = new SyscallManager({});
        const expected = execute(new CpuState(memory, syscalls, new CpuConfig()));
        assert.equal(JSON.stringify(expected), JSON.stringify([0x300, -1, 0x206, 5, 4, 3, 2, 1, 0]));
        const config = new CpuConfig();
        config.backend = 'wasm';
        const state = new CpuState(memory, syscalls, config);
        assert.equal(JSON.stringify(execute(state)), JSON.stringify(expected));
        assert.equal(config.compilation.interpreterRuns, 1);

        for (let attempt = 0; attempt < 100 && !config.compilation.wasmCompile.count; attempt++) {
            await new Promise(resolve => setTimeout(resolve, 5));
        }
        assert.equal(config.compilation.wasmCompile.count, 1);
        const sharedMemory = memory.wasmLayout!;
        assert.equal(sharedMemory.memory.buffer, memory.getPointerU8Array(entry, 4).buffer);
        let hostStores = 0;
        const storeByte = memory.sb.bind(memory);
        memory.sb = (address, value) => { hostStores++; storeByte(address, value); };
        assert.equal(JSON.stringify(execute(state)), JSON.stringify(expected));
        assert.equal(config.compilation.wasmRuns, 1);
        assert.equal(config.compilation.wasmDirectRuns, 1);
        assert.equal(hostStores, 0);
    });

    it('synchronizes mirrored VRAM reads from a compiled Wasm loop', async () => {
        const address = Memory.DEFAULT_FRAME_ADDRESS + 0x20;
        const mirror = address + 2 * Memory.EDRAM_SIZE;
        const memory = new TestMemory(mirror + 0x100);
        const entry = 0x100;
        const program = [
            0x24010001, // addiu r1, r0, 1
            0x8c640000, // loop: lw r4, 0(r3)
            0x24630004, // addiu r3, r3, 4
            0x1c20fffd, // bgtz r1, loop
            0x2421ffff, // delay slot: addiu r1, r1, -1
            0x03e00008, // jr ra
            0,
        ];
        program.forEach((word, index) => memory.sw(entry + index * 4, word));
        const config = new CpuConfig();
        config.backend = 'wasm';
        const state = new CpuState(memory, new SyscallManager({}), config);
        function execute() {
            state.setPC(entry);
            state.setGPR(3, mirror | 0x40000000);
            state.RA = 0x300;
            state.getFunction(entry).execute(state);
            return state.getGPR(4);
        }

        assert.equal(execute(), 0);
        for (let attempt = 0; attempt < 100 && !config.compilation.wasmCompile.count; attempt++) {
            await new Promise(resolve => setTimeout(resolve, 5));
        }
        memory.deferVramWrite(address, 8, 8, destination => destination?.fill(0x5A));
        assert.equal(execute(), 0x5A5A5A5A);
        assert.equal(config.compilation.wasmDirectRuns, 1);
    });
});
