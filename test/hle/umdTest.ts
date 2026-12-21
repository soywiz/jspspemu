import {CpuConfig, CpuState, SyscallManager} from '../../src/core/cpu/cpu_core';
import {getMemoryInstance} from '../../src/core/memory';
import {EmulatorContext} from '../../src/emu/context';
import {Emulator} from '../../src/emu/emulator';
import {ModuleManager} from '../../src/hle/manager/module';
import {sceUmdUser} from '../../src/hle/module/sceUmdUser';
import {SceKernelErrors} from '../../src/hle/SceKernelErrors';
import {assert, describe, it} from '../@microtest';

describe('PSP peripheral and system dialog imports', () => {
    it('round-trips the UMD popup mode and clears only an aligned remote latch', () => {
        const emulator = new Emulator();
        emulator.start();
        try {
            const context = emulator.context;
            const memory = context.memory;
            const state = new CpuState(memory, new SyscallManager(context), new CpuConfig());
            const call = (name: string, nid: number, arg = 0) => {
                const fn = context.moduleManager.getByName(name).getByNid(nid);
                assert.ok(fn);
                state.setGPR(4, arg);
                state.setGPR(2, -1);
                fn.call(context, state);
                return state.V0 >>> 0;
            };
            assert.equal(call('sceImpose', 0xE0887BC8), 0);
            for (const mode of [1, 0, 7]) {
                assert.equal(call('sceImpose', 0x72189C48, mode), 0);
                assert.equal(call('sceImpose', 0xE0887BC8), mode);
            }
            const address = 0x08810004;
            for (const nid of [0x2BCEC83E, 0x40D2F9F0]) {
                memory.memset(address - 4, 0xcc, 24);
                assert.equal(call('sceHprm', nid, 0), 0);
                assert.equal(call('sceHprm', nid, address + 1), 0);
                assert.equal(memory.lwu(address), 0xcccccccc);
                assert.equal(call('sceHprm', nid, address), 0);
                for (let i = 0; i < 16; i++) assert.equal(memory.lbu(address + i), 0);
                assert.equal(memory.lbu(address - 1), 0xcc);
                assert.equal(memory.lbu(address + 16), 0xcc);
            }
            for (const nid of [0x6332AA39, 0x91E70E35, 0xF88155F6]) {
                assert.equal(call('sceUtility', nid, 1), SceKernelErrors.ERROR_UTILITY_WRONG_TYPE);
            }
        } finally {
            emulator.stop();
        }
    });
});

describe('sceUmdUser', () => {
    it('links UMD replacement controls and keeps them independent of drive activation', () => {
        const context = new EmulatorContext();
        context.memory = getMemoryInstance();
        const modules = new ModuleManager(context);
        modules.registerModule({sceUmdUser});
        const module = modules.getByName('sceUmdUser');
        const prohibit = module.getByNid(0x87533940), permit = module.getByNid(0xCBE9F02A);
        assert.ok(prohibit && permit);
        const umd = module.getInstance(sceUmdUser)!;
        const state = new CpuState(context.memory, new SyscallManager(context), new CpuConfig());
        assert.equal(umd.replacementAllowed, false);
        for (const fn of [prohibit, permit, permit, prohibit, prohibit]) {
            state.setGPR(2, -1);
            fn.call(context, state);
            assert.equal(state.V0, 0);
            assert.equal(umd.replacementAllowed, fn === permit);
            assert.equal(umd.sceUmdGetDriveStat(), 0x32);
        }
        permit.call(context, state);
        assert.equal(umd.sceUmdDeactivate(1, 0), 0);
        prohibit.call(context, state);
        assert.equal(state.V0 >>> 0, SceKernelErrors.ERROR_UMD_NOT_READY);
        assert.equal(umd.replacementAllowed, true);
        assert.equal(umd.sceUmdGetDriveStat(), 0x12);
    });

    it('preserves the current drive state when deactivating in power-current mode', () => {
        const context = new EmulatorContext();
        context.memory = getMemoryInstance();
        const drive = 0x08810000;
        context.memory.getPointerStream(drive, 7)!.writeStringz('disc0:');
        const umd = new sceUmdUser(context);

        assert.equal(umd.sceUmdActivate(1, drive), 0);
        assert.equal(umd.sceUmdDeactivate(2, drive), 0);
        assert.equal(umd.sceUmdGetDriveStat(), 0x32);

        assert.equal(umd.sceUmdDeactivate(1, drive), 0);
        assert.equal(umd.sceUmdGetDriveStat(), 0x12);
        assert.equal(umd.sceUmdDeactivate(2, drive), 0);
        assert.equal(umd.sceUmdGetDriveStat(), 0x12);
    });
});
