import {Emulator} from "../../src/emu/emulator";
import {SceKernelErrors} from "../../src/hle/SceKernelErrors";
import {assert, describe, it} from "../@microtest";

describe('Multimedia library aliases', () => {
    it('shares ATRAC codec slots and releases IDs across the two import names', () => {
        const emu = new Emulator();
        emu.start();
        try {
            const {memory, moduleManager, threadManager} = emu.context;
            const alias = moduleManager.getByName('sceATRAC3plus_Library');
            const original = moduleManager.getByName('sceAtrac3plus');
            assert.ok(alias === original);
            const output = 0x08810000;
            const {state} = threadManager.create('atrac', output, 0x20);
            state.setGPR(4, 0x1000);
            alias.getByNid(0x780f88d1).call(emu.context, state);
            const id = state.V0;
            assert.equal(id, 0);
            state.setGPR(4, id);
            state.setGPR(5, output);
            original.getByNid(0xd6a5f2f7).call(emu.context, state);
            assert.equal(state.V0, 0);
            assert.equal(memory.lwu(output), 2048);
            original.getByNid(0x61eb33f5).call(emu.context, state);
            assert.equal(state.V0, 0);
            alias.getByNid(0x61eb33f5).call(emu.context, state);
            assert.equal(state.V0 >>> 0, SceKernelErrors.ATRAC_ERROR_BAD_ATRACID);
        } finally {
            emu.stop();
        }
    });

    it('resolves font library aliases to one instance and uses the same guest error output', () => {
        const emu = new Emulator();
        emu.start();
        try {
            const {memory, moduleManager, threadManager} = emu.context;
            const output = 0x08810000;
            const {state} = threadManager.create('fonts', output, 0x20);
            for (const library of ['sceLibFttt', 'sceFont']) {
                const module = moduleManager.getByName(library);
                assert.ok(module === moduleManager.getByName('sceLibFont'));
                memory.writeInt32(output, -1);
                state.setGPR(4, 0);
                state.setGPR(5, output);
                module.getByNid(0x27f6e642).call(emu.context, state);
                assert.equal(state.V0, 0);
                assert.equal(memory.lwu(output), 0x80460002);
                assert.ok(!module.getByNid(0x12345678));
            }
        } finally {
            emu.stop();
        }
    });
});
