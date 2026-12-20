import {CpuConfig, CpuState, SyscallManager} from '../../src/core/cpu/cpu_core';
import {getMemoryInstance} from '../../src/core/memory';
import {EmulatorContext} from '../../src/emu/context';
import {ModuleManager} from '../../src/hle/manager/module';
import {sceUmdUser} from '../../src/hle/module/sceUmdUser';
import {SceKernelErrors} from '../../src/hle/SceKernelErrors';
import {assert, describe, it} from '../@microtest';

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
