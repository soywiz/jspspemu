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

        it(`converts a clipped macroblock range to an RGB destination on the ${backend}`, () => {
            const emulator = new Emulator();
            emulator.interpreted = interpreted;
            emulator.start();
            try {
                const {memory, call} = syscallFixture(interpreted, emulator.context);
                const descriptor = 0x08830000, range = descriptor + 48;
                const planes = descriptor + 0x1000, output = planes + 0x1000;
                const stride = 24, pitch = stride * 4;
                const list = descriptor + 0x100, mePlanes = 0x00180000;
                memory.sw(descriptor, 2);
                memory.sw(descriptor + 4, 2);
                for (let index = 0; index < 8; index++) {
                    memory.sw(descriptor + 16 + index * 4, mePlanes + index * 256);
                    memory.memset(planes + index * 256, index < 4 ? 0x20 : 0x80, 256);
                    const packet = list + index * 16;
                    memory.sw(packet, planes + index * 256);
                    memory.sw(packet + 4, mePlanes + index * 256);
                    memory.sw(packet + 8, index < 7 ? packet + 16 : 0);
                    memory.sw(packet + 12, 256);
                }
                memory.memset(planes + 256 + 128, 0x80, 128);
                memory.memset(planes + 3 * 256 + 128, 0xe0, 128);
                assert.equal(call('sceMpegbase', 0xBEA18F91, list), 0);
                memory.sw(range, 1);
                memory.sw(range + 4, 1);
                memory.sw(range + 8, 4);
                memory.sw(range + 12, 3);
                memory.memset(output, 0xcc, 32 * pitch);
                assert.equal(call('sceMpegbase', 0x304882E1, output, 0, range, stride, descriptor), 0);
                assert.equal(memory.lwu(output), 0x00828282);
                assert.equal(memory.lwu(output + pitch), 0x00f2f2f2);
                assert.equal(memory.lwu(output + 15 * pitch + 60), 0x00f2f2f2);
                assert.equal(memory.lwu(output + 64), 0xcccccccc);
                assert.equal(memory.lwu(output + 16 * pitch), 0xcccccccc);

                memory.sw(range, 2);
                memory.memset(output, 0xcc, pitch);
                assert.equal(call('sceMpegbase', 0x304882E1, output, 0, range, stride, descriptor), SceKernelErrors.ERROR_INVALID_SIZE);
                assert.equal(memory.lwu(output), 0xcccccccc);
            } finally { emulator.stop(); }
        });

        it(`uses the guest color matrix for AVC and VME output on the ${backend}`, async () => {
            const emulator = new Emulator();
            emulator.interpreted = interpreted;
            emulator.start();
            const resumeScheduler = emulator.context.threadManager.pauseForSnapshot();
            try {
                emulator.context.symbolLookup = {getSymbolAt: () => null};
                const {memory, call} = syscallFixture(interpreted, emulator.context);
                const matrix = 0x08830000, avc = matrix + 32, vme = avc + 48;
                const y = matrix + 0x100, cbcr = y + 0x100, cb = cbcr + 0x100, cr = cb + 0x100;
                const output = matrix + 0x800, stride = 24, pitch = stride * 4;
                memory.memset(y, 80, 128);
                memory.memset(cb, 160, 32);
                memory.memset(cr, 112, 32);
                for (let offset = 0; offset < 128; offset += 2) {
                    memory.sb(cbcr + offset, 160);
                    memory.sb(cbcr + offset + 1, 112);
                }
                memory.sw(avc, 1);
                memory.sw(avc + 4, 1);
                memory.sw(avc + 8, 1);
                memory.sw(avc + 16, y);
                memory.sw(avc + 32, cbcr);
                memory.sw(avc + 36, cbcr + 64);
                memory.sw(vme, 1);
                memory.sw(vme + 4, 1);
                memory.sw(vme + 16, y);
                memory.sw(vme + 24, cb);
                memory.sw(vme + 28, cr);

                const cscAvc = () => call('sceMpegbase', 0x91929A21, output, 0, 0, avc);
                const cscVme = () => call('sceMpegbase', 0xCE8EB837, output, output, 0, vme);
                // R = Y + Cb, G = Y - Cb, B = Y - Cr after subtracting the input offsets.
                const coefficients = [128, 128, 0, 128, 0x380, 0, 128, 0, 0x380, 32, 1];
                coefficients.forEach((value, index) => memory.sh(matrix + (index << 1), value));
                assert.equal(call('sceMpegbase_driver', 0xAC9E717E, stride, matrix), 0);
                memory.memset(matrix, 0, 22);
                memory.memset(output, 0xcc, pitch * 16);
                assert.equal(cscAvc(), 0);
                assert.equal(memory.lwu(output), 0x00401050);
                assert.equal(memory.lwu(output + 2 * pitch + 60), 0x00401050);
                assert.equal(memory.lwu(output + 64), 0xcccccccc);
                assert.equal(memory.lwu(output + pitch), 0xcccccccc);
                assert.equal(cscVme(), 0);
                assert.equal(memory.lwu(output + pitch + 60), 0x00401050);
                assert.equal(memory.lwu(output + pitch + 64), 0xcccccccc);

                assert.equal(call('sceMpegbase', 0xAC9E717E, 16, 0), 0xffffffff);
                assert.equal(call('sceMpegbase', 0xAC9E717E, 16, matrix), SceKernelErrors.ERROR_MPEG_INVALID_VALUE);
                assert.equal(cscAvc(), 0);
                assert.equal(memory.lwu(output), 0x00401050);
                await emulator.saveState();
                assert.equal(call('sceMpegbase', 0x492B5E4B, stride), 0);
                assert.equal(cscAvc(), 0);
                assert.equal(memory.lwu(output), 0x008b4b31);
                await emulator.loadState();
                memory.sw(output, 0);
                assert.equal(cscAvc(), 0);
                assert.equal(memory.lwu(output), 0x00401050);
            } finally {
                emulator.stop();
                resumeScheduler();
            }
        });

        it(`copies tiled decoder output into separate Y, Cb and Cr planes on the ${backend}`, () => {
            const emulator = new Emulator();
            emulator.interpreted = interpreted;
            emulator.start();
            try {
                const {memory, call} = syscallFixture(interpreted, emulator.context);
                const descriptor = 0x08830000, source = descriptor + 0x100, output = descriptor + 0x2000;
                const width = 48, height = 32, slot = 0x200;
                const sizes = [512, 256, 512, 256, 256, 128, 256, 128];
                const order = [0, 2, 4, 6, 1, 3, 5, 7];
                memory.sw(descriptor, width);
                memory.sw(descriptor + 4, height);
                for (const [index, plane] of order.entries()) {
                    const address = plane % 2 ? 0x00180000 + plane * slot : source + plane * slot;
                    const bytes = Uint8Array.from({length: sizes[plane]}, (_, offset) =>
                        plane < 4 ? 0x20 + plane * 8 + Math.floor(offset / 16) % 8 :
                            0x10 + plane * 8 + Math.floor(offset / 16) % 8 + (offset & 1) * 0x60);
                    if (plane % 2) emulator.context.mediaEngine.writeLocalRam(address, bytes);
                    else memory.writeUint8Array(address, bytes);
                    memory.sw(descriptor + 12 + index * 4, address);
                }
                const lumaSize = width * height, chromaSize = lumaSize / 4;
                const cb = output + lumaSize + 4, cr = cb + chromaSize + 4;
                memory.sw(descriptor + 44, output);
                memory.sw(descriptor + 48, cb);
                memory.sw(descriptor + 52, cr);
                memory.memset(output, 0xcc, cr + chromaSize + 4 - output);
                assert.equal(call('sceVideocodec', 0xD95C24D5, descriptor, 0), 0);
                const y = memory.getPointerU8Array(output, lumaSize);
                for (let row = 0; row < height; row++) {
                    for (let x = 0; x < width; x++) {
                        assert.equal(y[row * width + x], 0x20 + ((row % 2) * 2 + ((x >> 4) & 1)) * 8 + (row >> 1) % 8);
                    }
                }
                for (const [address, component] of [[cb, 0], [cr, 0x60]]) {
                    const uv = memory.getPointerU8Array(address, chromaSize);
                    for (let row = 0; row < height / 2; row++) {
                        for (let x = 0; x < width / 2; x++) {
                            assert.equal(uv[row * (width / 2) + x],
                                0x30 + ((row % 2) * 2 + ((x >> 3) & 1)) * 8 + (row >> 1) % 8 + component);
                        }
                    }
                    assert.equal(memory.lbu(address + chromaSize), 0xcc);
                }
                assert.equal(memory.lbu(output + lumaSize), 0xcc);
                memory.sw(descriptor + 52, 0);
                memory.memset(output, 0xcc, lumaSize);
                assert.equal(call('sceVideocodec', 0xD95C24D5, descriptor, 0), 0xffffffff);
                assert.ok(y.every(byte => byte === 0xcc));
                memory.sw(descriptor, width - 1);
                assert.equal(call('sceVideocodec', 0xD95C24D5, descriptor, 0), SceKernelErrors.ERROR_AVC_VIDEO_INVALID_VALUE);
            } finally { emulator.stop(); }
        });
    }
});
