import {CpuConfig, CpuState, SyscallManager} from '../../src/core/cpu/cpu_core';
import {getMemoryInstance, Memory} from '../../src/core/memory';
import {EmulatorContext} from '../../src/emu/context';
import {ModuleManager} from '../../src/hle/manager/module';
import {sceOpenPSID} from '../../src/hle/module/sceOpenPSID';
import {assert, describe, it} from '../@microtest';

describe('sceOpenPSID', () => {
    function setup() {
        const context = new EmulatorContext();
        const memory = context.memory = getMemoryInstance();
        const modules = new ModuleManager(context);
        modules.registerModule({sceOpenPSID});
        const getId = modules.getByName('sceOpenPSID').getByNid(0xC69BEBCE);
        assert.ok(getId);
        const state = new CpuState(memory, new SyscallManager(context), new CpuConfig());
        return {memory, read(address: number) {
            state.setGPR(4, address);
            state.setGPR(2, -1);
            getId.call(context, state);
            assert.equal(state.V0, 0);
        }};
    }

    it('writes the same 16-byte identifier across launches without touching adjacent data', () => {
        const {memory, read} = setup();
        const address = 0x08810008;
        memory.memset(address - 1, 0xaa, 18);
        read(address);
        const id = memory.readBytes(address, 16).slice();
        assert.ok(id.some(byte => byte !== 0));
        assert.equal(memory.readUInt8(address - 1), 0xaa);
        assert.equal(memory.readUInt8(address + 16), 0xaa);
        const next = setup();
        next.memory.memset(address, 0x55, 16);
        next.read(address);
        assert.equal(next.memory.readBytes(address, 16).join(), id.join());
    });

    it('skips invalid or truncated output buffers', () => {
        const {memory, read} = setup();
        const tail = Memory.MAIN_OFFSET + memory.mainRamSize - 4;
        memory.sw(tail, 0x12345678);
        read(0);
        read(tail);
        assert.equal(memory.readUInt32(tail), 0x12345678);
    });
});
