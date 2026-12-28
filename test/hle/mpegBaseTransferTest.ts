import {Emulator} from '../../src/emu/emulator';
import {SceKernelErrors} from '../../src/hle/SceKernelErrors';
import {assert, describe, it} from '../@microtest';
import {syscallFixture} from './syscallFixture';

describe('MPEG base transfers', () => {
    for (const interpreted of [false, true]) {
        const backend = interpreted ? 'interpreter' : 'JavaScript JIT';
        it(`moves PES packets and selected AVC planes through MPEG imports on the ${backend}`, () => {
            const emulator = new Emulator();
            emulator.interpreted = interpreted;
            emulator.start();
            try {
                const {memory, call} = syscallFixture(interpreted, emulator.context);
                const mpegbase = (nid: number, ...args: number[]) => call('sceMpegbase', nid, ...args);
                const list = 0x08830000, source = list + 0x1000, destination = source + 0x2000;
                const input = list + 0x200, output = input + 0x40;
                const planeSize = [512, 256, 512, 256, 256, 128, 256, 128];
                const mediaAddress = 0x00180000;
                const slot = 0x240;
                for (let plane = 0; plane < 8; plane++) {
                    memory.memset(source + plane * slot, 0x10 + plane, planeSize[plane]);
                    memory.memset(destination + plane * slot, 0xcc, slot);
                    memory.sw(input + 16 + plane * 4, mediaAddress + plane * slot);
                    memory.sw(output + 16 + plane * 4, destination + plane * slot);
                    const descriptor = list + plane * 32;
                    memory.sw(descriptor, source + plane * slot);
                    memory.sw(descriptor + 4, mediaAddress + plane * slot);
                    memory.sw(descriptor + 8, descriptor + 32);
                    memory.sw(descriptor + 12, 0x80000000 | planeSize[plane]);
                }
                const tail = list + 8 * 32, result = destination + 8 * slot;
                memory.sw(tail, source);
                memory.sw(tail + 4, result);
                memory.sw(tail + 8, 0);
                memory.sw(tail + 12, 7);
                memory.memset(result, 0xcc, 8);
                assert.equal(mpegbase(0xBEA18F91, list), 0);
                assert.equal(memory.getPointerU8Array(result, 8).join(), '16,16,16,16,16,16,16,204');

                memory.sw(input, 32);
                memory.sw(input + 4, 48);
                assert.equal(mpegbase(0x7AC0321A, output, input, 1), 0);
                for (let plane = 0; plane < 8; plane++) {
                    const expected = (plane & 3) < 2 ? 0x10 + plane : 0xcc;
                    assert.ok(memory.getPointerU8Array(destination + plane * slot, planeSize[plane]).every(byte => byte === expected));
                }
                assert.equal(mpegbase(0x7AC0321A, output, input, 2), 0);
                for (let plane = 0; plane < 8; plane++) {
                    assert.ok(memory.getPointerU8Array(destination + plane * slot, planeSize[plane]).every(byte => byte === 0x10 + plane));
                    assert.equal(memory.lbu(destination + plane * slot + planeSize[plane]), 0xcc);
                }
                memory.sw(tail + 8, tail);
                memory.memset(result, 0xcc, 8);
                assert.equal(mpegbase(0xBEA18F91, list), SceKernelErrors.ERROR_MPEG_INVALID_VALUE);
                assert.equal(memory.lbu(result), 0xcc);
            } finally { emulator.stop(); }
        });
    }
});
