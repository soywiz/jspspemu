import {CpuConfig, CpuState, SyscallManager} from '../../src/core/cpu/cpu_core';
import {getMemoryInstance, Memory} from '../../src/core/memory';
import {EmulatorContext} from '../../src/emu/context';
import {ModuleManager} from '../../src/hle/manager/module';
import {sceOpenPSID} from '../../src/hle/module/sceOpenPSID';
import {assert, describe, it} from '../@microtest';
import {syscallFixture} from './syscallFixture';

describe('sceOpenPSID', () => {
    for (const interpreted of [false, true]) {
        const backend = interpreted ? 'interpreter' : 'JavaScript JIT';
        it(`digests guest buffers through the DDRDB driver on the ${backend}`, () => {
            const {memory, call, modules} = syscallFixture(interpreted);
            const digest = (input: number, size: number, output: number) => call('sceDdrdb_driver', 0x40CB752A, input, size, output);
            const data = 0x08830000, output = data + 0x1000;
            const error = 0x80530300;
            const hex = () => Array.from(memory.readBytes(output, 20), byte => byte.toString(16).padStart(2, '0')).join('');
            memory.writeUint8Array(data, Uint8Array.from({length: 2048}, (_, index) => index));
            memory.memset(output - 1, 0x56, 22);
            assert.equal(digest(data, 2048, output), 0);
            assert.equal(hex(), 'f10ccfde60c17db26e7d85d35665c7661dbbeb2c');
            assert.equal(memory.lbu(output - 1), 0x56);
            assert.equal(memory.lbu(output + 20), 0x56);
            assert.equal(digest(data, 2049, output), error);
            assert.equal(digest(data, -1, output), error);
            assert.equal(digest(0, 1, output), error);
            assert.equal(digest(data, 1, Memory.MAIN_OFFSET + memory.mainRamSize - 19), error);
            assert.equal(hex(), 'f10ccfde60c17db26e7d85d35665c7661dbbeb2c');
            assert.equal(digest(0, 0, output), 0);
            assert.equal(hex(), 'da39a3ee5e6b4b0d3255bfef95601890afd80709');
            assert.ok(modules.getByName('sceOpenPSID').getByNid(0x40CB752A)?.unimplemented);
        });
    }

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
