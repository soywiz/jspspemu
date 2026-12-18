import {getMemoryInstance} from '../../src/core/memory';
import {EmulatorContext} from '../../src/emu/context';
import {sceUmdUser} from '../../src/hle/module/sceUmdUser';
import {assert, describe, it} from '../@microtest';

describe('sceUmdUser', () => {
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
