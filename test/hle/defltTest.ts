import {deflateSync} from 'node:zlib';
import {CpuConfig, CpuState, SyscallManager} from '../../src/core/cpu/cpu_core';
import {getMemoryInstance} from '../../src/core/memory';
import {EmulatorContext} from '../../src/emu/context';
import {ModuleManager} from '../../src/hle/manager/module';
import {registerModulesAndSyscalls} from '../../src/hle/pspmodules';
import {SceKernelErrors} from '../../src/hle/SceKernelErrors';
import {assert, describe, it} from '../@microtest';

describe('sceDeflt', () => {
    function setup() {
        const context = new EmulatorContext();
        const memory = context.memory = getMemoryInstance();
        const syscalls = new SyscallManager(context);
        const modules = new ModuleManager(context);
        registerModulesAndSyscalls(syscalls, modules);
        const decompress = modules.getByName('sceDeflt').getByNid(0xA9E4FB28);
        const state = new CpuState(memory, syscalls, new CpuConfig());
        const src = 0x08810000;
        const dst = 0x08820000;
        const crc = 0x08830000;
        return {memory, src, dst, crc, call(size: number, checksumAddress: number) {
            state.setGPR(4, dst);
            state.setGPR(5, size);
            state.setGPR(6, src);
            state.setGPR(7, checksumAddress);
            decompress.call(context, state);
            return state.V0 >>> 0;
        }};
    }

    it('decompresses one stream from guest memory and returns its CRC-32', () => {
        const {memory, src, dst, crc, call} = setup();
        const payload = Buffer.from('123456789');
        const stream = deflateSync(payload);
        memory.writeUint8Array(src, Buffer.concat([stream, Buffer.from([0xde, 0xad])]));
        memory.memset(dst, 0xca, 16);
        assert.equal(call(payload.length, crc), payload.length);
        assert.equal(Buffer.from(memory.readBytes(dst, payload.length)).toString(), payload.toString());
        assert.equal(memory.readUInt8(dst + payload.length), 0xca);
        assert.equal(memory.readUInt32(crc), 0xcbf43926);
    });

    it('supports stored and dynamic Huffman blocks without a checksum pointer', () => {
        const {memory, src, dst, call} = setup();
        const payload = Buffer.from('a longer message with repetitions. '.repeat(240));
        for (const level of [0, 6]) {
            memory.writeUint8Array(src, deflateSync(payload, {level}));
            assert.equal(call(payload.length + 32, 0), payload.length);
            assert.equal(Buffer.from(memory.readBytes(dst, payload.length)).toString(), payload.toString());
        }
    });

    it('rejects short output buffers and invalid stream checksums', () => {
        const {memory, src, dst, crc, call} = setup();
        const payload = Buffer.from('123456789'.repeat(5000));
        const stream = deflateSync(payload);
        memory.writeUint8Array(src, stream);
        memory.memset(dst, 0xca, 9);
        memory.writeInt32(crc, 0x12345678);
        assert.equal(call(8, crc), SceKernelErrors.ERROR_INVALID_SIZE);
        assert.equal(memory.readUInt8(dst + 8), 0xca);

        stream[stream.length - 1] ^= 1;
        memory.writeUint8Array(src, stream);
        assert.equal(call(payload.length, crc), SceKernelErrors.ERROR_INVALID_FORMAT);
        assert.equal(memory.readUInt32(crc), 0x12345678);
    });
});
