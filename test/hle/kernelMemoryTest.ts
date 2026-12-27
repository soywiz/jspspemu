import {SceKernelErrors} from '../../src/hle/SceKernelErrors';
import {assert, describe, it} from '../@microtest';
import {syscallFixture} from './syscallFixture';

describe('PSP kernel memory exports', () => {
    for (const interpreted of [false, true]) {
        const backend = interpreted ? 'interpreter' : 'JavaScript JIT';
        it(`queries and resizes tracked memory blocks on the ${backend}`, () => {
            const {memory, call} = syscallFixture(interpreted);
            const kernel = (nid: number, ...args: number[]) => call('SysMemForKernel', nid, ...args);
            const name = 0x08820000, out = name + 0x100;
            memory.getPointerStream(name)!.writeStringz('kernel-block');
            const max = kernel(0xE6581468, 1);
            const block = kernel(0x7158CE7E, 1, name, 0, 257, 0);
            const address = kernel(0xF12A62F7, block);
            assert.equal(address, 0x88000000);
            assert.equal(kernel(0xE6581468, 1), max - 512);
            assert.equal(kernel(0xFAF29F34, address + 4, out, out + 4), 0);
            assert.equal(memory.lwu(out), 1);
            assert.equal(memory.lwu(out + 4), block);
            for (const nid of [0x55A40B2C, 0xC4EEAF20]) {
                memory.sw(out, 16);
                assert.equal(kernel(nid, 1, out), 0);
                assert.equal(memory.lwu(out + 4), address);
                assert.equal(memory.lwu(out + 12), 0xC);
            }
            memory.sw(out, 56);
            assert.equal(kernel(0xE860BE8F, block, out), 0);
            assert.equal(memory.getPointerStream(out + 4)!.readStringz(), 'kernel-block');
            assert.equal(memory.lwu(out + 40), address);
            assert.equal(memory.lwu(out + 44), 257);
            assert.equal(kernel(0xFB5BEB66, block, 256, 0), SceKernelErrors.ERROR_KERNEL_FAILED_RESIZE_MEMBLOCK);
            assert.equal(kernel(0xFB5BEB66, block, 0, 256), 0);
            assert.equal(kernel(0xE860BE8F, block, out), 0);
            assert.equal(memory.lwu(out + 44), 513);
            assert.equal(kernel(0xB6D61D02, block), 0);
            assert.equal(kernel(0xE6581468, 1), max);
            assert.equal(kernel(0xFAF29F34, address, out, out + 4), 0xFFFFFFFF);
        });

        it(`shares firmware metadata and performs kernel copies and fills on the ${backend}`, () => {
            const {memory, call} = syscallFixture(interpreted);
            const kernel = (nid: number, ...args: number[]) => call('SysMemForKernel', nid, ...args);
            const src = 0x08820000, dst = src + 0x100;
            const userVersion = call('SysMemUserForUser', 0x3FC9AE6A);
            assert.equal(kernel(0x3FC9AE6A), userVersion);
            assert.equal(call('SysMemUserForUser', 0x7591C7DB, 0x05050000), 0);
            assert.equal(kernel(0xB4F00CB5), 0x05050000);
            for (const nid of [0x07C586A1, 0x458A70B5, 0x4823B9D9, 0x6373995D, 0x864EBFD7, 0xA3B0B6BC, 0xDA07DC6E]) {
                assert.equal(kernel(nid), memory.mainRamSize > 32 * 1024 * 1024 ? 1 : 0);
            }
            assert.equal(kernel(0x6D9E2DD6), memory.mainRamSize);
            assert.equal(kernel(0x8AE776AF, src, 0xA5, 16), src);
            assert.equal(kernel(0x22A114DC, src + 4, 0x12345678, 4), 0);
            assert.equal(kernel(0x181065AB, dst, src, 16), dst);
            assert.equal(memory.lwu(dst), 0xA5A5A5A5);
            assert.equal(memory.lwu(dst + 4), 0x12345678);
            assert.equal(kernel(0x9BAC123D, dst + 4, dst, 12), dst + 4);
            assert.equal(memory.lwu(dst + 8), 0x12345678);
        });
    }
});
