import {Emulator} from "../../src/emu/emulator";
import {SceKernelErrors} from "../../src/hle/SceKernelErrors";
import {sceLibFont} from "../../src/hle/module/sceLibFont";
import {assert, describe, it} from "../@microtest";

describe('Multimedia library aliases', () => {
    it('shares display modes and brightness between user and driver imports', () => {
        const emu = new Emulator();
        emu.start();
        try {
            const {memory, moduleManager, threadManager} = emu.context;
            const user = moduleManager.getByName('sceDisplay');
            const driver = moduleManager.getByName('sceDisplay_driver');
            const output = 0x08810000;
            const {state} = threadManager.create('display', output, 0x20);
            const call = (lib: typeof user, nid: number, a = 0, b = 0) => {
                state.setGPR(4, a);
                state.setGPR(5, b);
                lib.getByNid(nid).call(emu.context, state);
                return state.V0 >>> 0;
            };
            memory.sw(output + 4, -1);
            assert.equal(call(user, 0x31c4baa8, output, output + 4), 0);
            assert.equal(memory.lw(output), 84);
            assert.equal(memory.lw(output + 4), 0);
            assert.equal(call(driver, 0x9e3c6dc6, 60, 1), 0);
            assert.equal(call(driver, 0x9e3c6dc6, -1), SceKernelErrors.ERROR_INVALID_ARGUMENT);
            assert.equal(call(driver, 0x9e3c6dc6, 101), SceKernelErrors.ERROR_INVALID_ARGUMENT);
            assert.equal(call(driver, 0x9e3c6dc6, 84, 2), SceKernelErrors.ERROR_INVALID_MODE);
            assert.equal(call(user, 0x31c4baa8, output, output + 4), 0);
            assert.equal(memory.lw(output), 60);
            assert.equal(memory.lw(output + 4), 0);
            assert.equal(call(user, 0xa544c486, 0x80000007), 0);
            assert.equal(call(user, 0x7ed59bc4, 1), 0);
            assert.equal(call(driver, 0xbf79f646, output), 0);
            assert.equal(memory.lwu(output), 0x80000007);
            assert.equal(call(driver, 0x03f16fd4, 9), 0);
            assert.equal(call(driver, 0x3552ab11, 0), 0);
            assert.equal(call(user, 0xbf79f646, output), 0);
            assert.equal(memory.lwu(output), 9);
            assert.equal(call(driver, 0x996881d2), 0x0103000b);
            threadManager.dispatchEnabled = false;
            assert.equal(call(user, 0xe38ca615), SceKernelErrors.ERROR_KERNEL_WAIT_CAN_NOT_WAIT >>> 0);
        } finally {
            emu.stop();
        }
    });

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
            const canonical = moduleManager.getByName('sceLibFont');
            for (const library of ['sceLibFttt', 'sceFont']) {
                const module = moduleManager.getByName(library);
                assert.equal(module.getInstance(sceLibFont), canonical.getInstance(sceLibFont));
                assert.equal(module.getByNid(0x27f6e642), canonical.getByNid(0x27f6e642));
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
