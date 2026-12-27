import {deflateRawSync, gzipSync} from 'node:zlib';
import {SceKernelErrors} from '../../src/hle/SceKernelErrors';
import {assert, describe, it} from '../@microtest';
import {syscallFixture} from './syscallFixture';

describe('PSP kernel utility exports', () => {
    for (const interpreted of [false, true]) {
        const backend = interpreted ? 'interpreter' : 'JavaScript JIT';
        it(`returns the raw DEFLATE cursor and gzip CRC on the ${backend}`, () => {
            const {memory, call} = syscallFixture(interpreted);
            const kernel = (nid: number, ...args: number[]) => call('UtilsForKernel', nid, ...args);
            const src = 0x08820000, dst = src + 0x1000, result = src + 0x2000;
            const payload = Buffer.from('123456789');
            for (const raw of [deflateRawSync(payload), deflateRawSync(payload, {level: 0})]) {
                memory.getPointerU8Array(src, raw.length + 4).set(Buffer.concat([raw, Buffer.alloc(4, 0xFF)]));
                assert.equal(kernel(0xE8DB3CE6, dst, payload.length, src, result), payload.length);
                assert.equal(memory.lwu(result), src + raw.length);
                assert.equal(memory.getPointerU8Array(dst, payload.length).join(), payload.join());
                assert.equal(kernel(0xE8DB3CE6, dst, payload.length - 1, src, result), SceKernelErrors.ERROR_ERROR);
                assert.equal(memory.lwu(result), src + raw.length);
            }
            const gzip = gzipSync(payload);
            memory.getPointerU8Array(src, gzip.length).set(gzip);
            assert.equal(kernel(0x78934841, dst, payload.length, src, result), payload.length);
            assert.equal(memory.lwu(result), 0xCBF43926);
        });

        it(`uses the current hash and cache engines on the ${backend}`, () => {
            const {memory, call} = syscallFixture(interpreted);
            const kernel = (nid: number, ...args: number[]) => call('UtilsForKernel', nid, ...args);
            const src = 0x08820000, dst = src + 0x1000;
            memory.getPointerU8Array(src, 3).set([0x61, 0x62, 0x63]);
            assert.equal(kernel(0x840259F1, src, 3, dst), 0);
            assert.equal(Buffer.from(memory.getPointerU8Array(dst, 20)).toString('hex'), 'a9993e364706816aba3e25717850c26c9cd0d89d');
            const ranges: number[][] = [];
            let all = 0;
            const rangeListener = memory.invalidateDataRange.add((start, end) => ranges.push([start, end]));
            const allListener = memory.invalidateDataAll.add(() => { all++; });
            try {
                assert.equal(kernel(0x3EE30821, src | 0x80000000, 64), 0);
                assert.equal(kernel(0xBFA98062, src | 0x80000000, 64), 0);
                assert.equal(ranges.map(range => range.join(':')).join(','), `${src}:${src + 64},${src}:${src + 64}`);
                assert.equal(kernel(0xBFA98062, src + 1, 64), SceKernelErrors.ERROR_KERNEL_NOT_CACHE_ALIGNED);
                assert.equal(kernel(0x79D1C3FA), 0);
                assert.equal(kernel(0xB435DEC5), 0);
                assert.equal(all, 2);
            } finally {
                rangeListener.cancel();
                allListener.cancel();
            }
            assert.equal(kernel(0x920F104A), 0);
        });

        it(`dispatches and releases guest RTC hooks on the ${backend}`, () => {
            const {memory, state, call} = syscallFixture(interpreted);
            const kernel = (nid: number, ...args: number[]) => call('UtilsForKernel', nid, ...args);
            const user = (nid: number, ...args: number[]) => call('UtilsForUser', nid, ...args);
            const input = 0x08820000, output = input + 0x200;
            const clock = input, store = input + 0x40;
            [0x03801025, 0x03e00008, 0].forEach((word, i) => memory.sw(clock + 4 * i, word));
            [0xac9c0000, 0x24020003, 0x03e00008, 0].forEach((word, i) => memory.sw(store + 4 * i, word));
            assert.equal(user(0xBDBFCA89, output), SceKernelErrors.ERROR_NOT_INITIALIZED);
            state.setGPR(28, 0x12345678);
            assert.equal(kernel(0x23A0C5BA, clock, store, store, store), 0);
            assert.equal(kernel(0x23A0C5BA, clock + 1, store, store, store), SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR);
            state.setGPR(28, 0x33333333);
            assert.equal(user(0x91E4F6A7), 0x12345678);
            for (const nid of [0x27CC57F0, 0x71EC4271, 0xBDBFCA89]) {
                memory.sw(output, -1);
                assert.equal(user(nid, output, 0), 3);
                assert.equal(memory.lwu(output), 0x12345678);
            }
            assert.equal(state.getGPR(28) >>> 0, 0x33333333);
            assert.equal(kernel(0x41887EF4), 0);
            assert.equal(user(0xBDBFCA89, output), SceKernelErrors.ERROR_NOT_INITIALIZED);
            assert.ok(user(0x27CC57F0, 0) > 0);
        });
    }
});
