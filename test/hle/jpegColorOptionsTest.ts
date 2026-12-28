import {create as createMemory} from '../../src/core/memory';
import {Emulator} from '../../src/emu/emulator';
import {SceKernelErrors as Errors} from '../../src/hle/SceKernelErrors';
import {assert, describe, it} from '../@microtest';
import {syscallFixture} from './syscallFixture';

describe('PSP MJPEG color options', () => {
    for (const backend of ['javascript', 'interpreter', 'wasm'] as const) {
        it(`converts planar YCbCr to all display formats on ${backend}`, () => {
            const emulator = new Emulator(createMemory());
            emulator.cpuConfig.backend = backend;
            emulator.start();
            const {context} = emulator;
            const {threadManager, memory} = context;
            const resume = threadManager.pauseForSnapshot();
            try {
                const {clock} = threadManager;
                clock.leaveIdle();
                const thread = threadManager.create('MJPEG color options', 0, 0x20, 0x2000);
                const {call} = syscallFixture(backend === 'interpreter', context, thread.state);
                const invoke = (nid: number, ...args: number[]) => {
                    call('sceJpeg', nid, ...args);
                    clock.advanceMicroseconds(1000);
                    while (clock.runDue()) {}
                    return thread.state.V0 >>> 0;
                };
                const input = 0x08830000, output = 0x04014000;
                const width = 16, height = 32, stride = 24;
                const dimensions = (width << 16) | height;
                const lumaSize = width * height, chromaSize = lumaSize / 4;
                const planes = new Uint8Array(lumaSize + 2 * chromaSize).fill(128);
                planes.fill(81, 0, lumaSize / 2);
                planes.fill(149, lumaSize / 2, lumaSize);
                planes.fill(90, lumaSize, lumaSize + chromaSize / 2);
                planes.fill(240, lumaSize + chromaSize, lumaSize + chromaSize * 3 / 2);
                memory.writeUint8Array(input, planes);
                assert.equal(invoke(0xAC9E70E6), 0);

                const pairs = [
                    [0, 0x087d, 0x94b2], [1, 0x043d, 0x4a52], [2, 0x000e, 0x0999], [3, 0x000e0eee, 0x00959595],
                    [0x10, 0x001f, 0x9cd3], [0x11, 0x001f, 0x4e73], [0x12, 0x000f, 0x0999], [0x13, 0x000000fe, 0x009b9b9b],
                ];
                const size = stride * height * 4;
                for (const [option, first, last] of pairs) {
                    const wide = (option & 15) === 3;
                    const bytes = wide ? 4 : 2;
                    const read = (address: number) => wide ? memory.lwu(address) : memory.lhu(address);
                    memory.memset(output - 1, 0xcc, size + 2);
                    assert.equal(invoke(0xA06A75C4, output, input, dimensions, stride, option), 0);
                    assert.equal(read(output), first);
                    assert.equal(read(output + 15 * stride * bytes + 15 * bytes), first);
                    assert.equal(read(output + 16 * stride * bytes), last);
                    assert.equal(read(output + 31 * stride * bytes + 15 * bytes), last);
                    for (let row = 0; row < height; row++) {
                        assert.equal(memory.lbu(output + (row * stride + width) * bytes), 0xcc);
                    }
                    assert.equal(memory.lbu(output - 1), 0xcc);
                    assert.equal(memory.lbu(output + stride * height * bytes), 0xcc);
                }

                memory.memset(output, 0xcc, size);
                assert.equal(invoke(0xA06A75C4, output, input, dimensions, stride, 4), Errors.ERROR_JPEG_INVALID_COLOR_FORMAT);
                assert.equal(invoke(0xA06A75C4, output, input, dimensions, stride, 0x23), Errors.ERROR_JPEG_INVALID_COLOR_FORMAT);
                assert.equal(invoke(0xA06A75C4, output, input, dimensions, 1025, 0x23), Errors.ERROR_JPEG_INVALID_SIZE);
                assert.equal(invoke(0xA06A75C4, output, input, (721 << 16) | height, stride, 3), Errors.ERROR_JPEG_INVALID_SIZE);
                assert.equal(invoke(0xA06A75C4, 0, input, dimensions, stride, 3), Errors.ERROR_INVALID_POINTER);
                assert.equal(invoke(0xA06A75C4, output, 0, dimensions, stride, 3), Errors.ERROR_INVALID_POINTER);
                assert.equal(memory.lwu(output), 0xcccccccc);
                assert.ok(memory.readBytes(input, planes.length).every((value, index) => value === planes[index]));

                const ramOutput = 0x08840000;
                memory.memset(ramOutput, 0x9a, size);
                memory.setDataCacheEnabled(true);
                assert.equal(memory.lwu(ramOutput), 0x9a9a9a9a);
                assert.ok(memory.probeDataCache(ramOutput));
                assert.equal(invoke(0xA06A75C4, ramOutput, input, dimensions, stride, 3), 0);
                assert.ok(!memory.probeDataCache(ramOutput));
                assert.equal(memory.lwu(ramOutput), 0x000e0eee);
            } finally {
                emulator.stop();
                resume();
            }
        });
    }
});
