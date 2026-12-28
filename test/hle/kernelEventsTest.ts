import {SceKernelErrors} from '../../src/hle/SceKernelErrors';
import {assert, describe, it} from '../@microtest';
import {syscallFixture} from './syscallFixture';

describe('PSP kernel event dispatch', () => {
    for (const interpreted of [false, true]) {
        const backend = interpreted ? 'interpreter' : 'JavaScript JIT';
        it(`filters and runs event callbacks with the registered GP on the ${backend}`, () => {
            const {memory, state, call} = syscallFixture(interpreted);
            const event = (nid: number, ...args: number[]) => call('sceSysEventForKernel', nid, ...args);
            const handler = 0x08820000, out = handler + 0x100, code = handler + 0x200, stopped = out + 8;
            memory.getPointerU8Array(handler, 64).fill(0);
            memory.sw(handler, 64);
            memory.sw(handler + 8, 0x20);
            memory.sw(handler + 12, code);
            [0xace40000, 0xacfc0004, 0x2402fff9, 0x03e00008, 0].forEach((word, index) => memory.sw(code + index * 4, word));
            state.setGPR(28, 0x11223344);
            assert.equal(event(0xCD9E4BB5, handler), 0);
            assert.equal(event(0x68D55505), handler);
            assert.equal(event(0xAEB300AE, handler | 0x40000000), 1);
            assert.equal(event(0xCD9E4BB5, handler), SceKernelErrors.ERROR_KERNEL_FOUND_HANDLER);
            memory.sw(out, -1);
            assert.equal(event(0x36331294, 0x10, 123, 0, 0, out, 1, stopped), 0);
            assert.equal(memory.lw(out), -1);
            state.setGPR(28, 0x55667788);
            assert.equal(event(0x36331294, 0x20, 123, 0, 0, out, 1, stopped), 0xFFFFFFF9);
            assert.equal(memory.lwu(out), 123);
            assert.equal(memory.lwu(out + 4), 0x11223344);
            assert.equal(memory.lwu(stopped), handler);
            assert.equal(state.getGPR(28) >>> 0, 0x55667788);
            assert.equal(memory.lbu(handler + 20), 0);
            assert.equal(event(0xD7D3FDCD, handler), 0);
            assert.equal(event(0x68D55505), 0);
        });

        it(`runs suspend slots forward and resume slots backward on the ${backend}`, () => {
            const {memory, state, call} = syscallFixture(interpreted);
            const suspend = (nid: number, ...args: number[]) => call('sceSuspendForKernel', nid, ...args);
            const out = 0x08820000, resume = out + 16, code = out + 0x100;
            [
                0xaca40000, 0xacbc0004, 0x8ca80008, 0x25080001, 0xaca80008, 0x03e00008, 0,
            ].forEach((word, index) => memory.sw(code + index * 4, word));
            memory.getPointerU8Array(out, 32).fill(0);
            state.setGPR(28, 0x12345678);
            assert.equal(suspend(0x91A77137, 32, code, out), 0xFFFFFFFF);
            assert.equal(suspend(0x91A77137, 3, code, out), 0);
            state.setGPR(28, 0x12121212);
            assert.equal(suspend(0xB43D1A8C, 3, code, resume), 0);
            state.setGPR(28, 0x31313131);
            assert.equal(suspend(0xB43D1A8C, 31, code, resume), 0);
            assert.equal(suspend(0x91A77137, 31, code, out), 0);
            assert.equal(suspend(0x8F58B1EC, 300), 0);
            assert.equal(memory.lwu(out), 300);
            assert.equal(memory.lwu(out + 4), 0x31313131);
            assert.equal(memory.lwu(out + 8), 2);
            assert.equal(memory.lwu(resume + 8), 0);
            assert.equal(suspend(0x0AB0C6F3, 500), 0);
            assert.equal(memory.lwu(resume), 500);
            assert.equal(memory.lwu(resume + 4), 0x12121212);
            assert.equal(memory.lwu(resume + 8), 2);
            assert.equal(suspend(0x91A77137, 3, 0, 0), 0);
            assert.equal(suspend(0x91A77137, 31, 0, 0), 0);
            assert.equal(suspend(0x8F58B1EC, 400), 0);
            assert.equal(memory.lwu(out), 300);
        });
    }
});
