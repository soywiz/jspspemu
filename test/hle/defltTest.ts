import {deflateRawSync, deflateSync, gzipSync} from 'node:zlib';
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
        const state = new CpuState(memory, syscalls, new CpuConfig());
        const src = 0x08810000;
        const dst = 0x08820000;
        const crc = 0x08830000;
        const invoke = (library: string, nid: number, ...args: number[]) => {
            args.forEach((value, i) => state.setGPR(4 + i, value));
            modules.getByName(library).getByNid(nid).call(context, state);
            return state.V0 >>> 0;
        };
        return {memory, src, dst, crc, invoke, call(size: number, checksumAddress: number, nid = 0xA9E4FB28) {
            return invoke('sceDeflt', nid, dst, size, src, checksumAddress);
        }};
    }

    it('decodes raw DEFLATE and gzip with optional fields and checks output bounds', () => {
        const {memory, src, dst, crc, call, invoke} = setup();
        const payload = Buffer.from('123456789');
        const gzip = gzipSync(payload);
        // Fixed header with FEXTRA, FNAME, FCOMMENT and FHCRC (low CRC-32 bits 0xf436).
        const named = Buffer.concat([Buffer.from([31, 139, 8, 30, 0, 0, 0, 0, 0, 3, 2, 0, 45, 46]),
            Buffer.from('sample.txt\0comment\0'), Buffer.from([0x36, 0xf4]), gzip.subarray(10)]);
        for (const [nid, stream] of [[0x44054e03, deflateRawSync(payload)], [0x6dbcf897, gzip], [0x6dbcf897, named]] as const) {
            memory.writeUint8Array(src, stream);
            assert.equal(invoke('sceDeflt', 0x1b5b82bc, src), Number(nid === 0x6dbcf897));
            memory.memset(dst, 0xca, 16);
            memory.sw(crc, 55);
            assert.equal(call(8, crc, nid), SceKernelErrors.ERROR_INVALID_SIZE);
            assert.equal(memory.lwu(crc), 55);
            assert.equal(memory.readUInt8(dst), 0xca);
            assert.equal(call(9, crc, nid), 9);
            assert.equal(memory.lwu(crc), 0xcbf43926);
            assert.equal(Buffer.from(memory.readBytes(dst, 9)).toString(), payload.toString());
            assert.equal(memory.readUInt8(dst + 9), 0xca);
        }
        for (const index of [2, 3, 33, named.length - 8, named.length - 4]) {
            const bad = Buffer.from(named);
            bad[index] ^= 0x80;
            memory.writeUint8Array(src, bad);
            memory.sw(dst, 77);
            assert.equal(call(9, 0, 0x6dbcf897), SceKernelErrors.ERROR_INVALID_FORMAT);
            assert.equal(memory.lw(dst), 77);
        }
        assert.equal(invoke('sceDeflt', 0x1b5b82bc, 0), 0);
    });

    it('continues Adler-32 with the caller seed and rejects out-of-range data', () => {
        const {memory, src, invoke} = setup();
        memory.writeUint8Array(src, Buffer.from('Wikipedia'));
        const adler = (seed: number, ptr: number, size: number) => invoke('sceAdler', 0x9702ef11, seed, ptr, size);
        const first = adler(1, src, 4);
        assert.equal(adler(first, src + 4, 5), 0x11e60398);
        assert.equal(adler(1, src, 9), 0x11e60398);
        assert.equal(adler(first, src, 0), first);
        assert.equal(adler(1, src, 0xffffffff), 0xffffffff);
        assert.equal(adler(1, 0, 9), 0xffffffff);
    });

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
