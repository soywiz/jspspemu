import {MipsAssembler} from '../../src/core/cpu/cpu_assembler';
import {CpuExecutor} from '../../src/core/cpu/cpu_executor';
import {Emulator} from '../../src/emu/emulator';
import {PsmfProgramReader, PsmfVideoReader, readPsmfHeader} from '../../src/format/psmf';
import {downloadFileAsync, waitAsync} from '../../src/global/async';
import {Microtask} from '../../src/global/utils';
import {SceKernelErrors} from '../../src/hle/SceKernelErrors';
import {assert, describe, it} from '../@microtest';
import {syscallFixture} from './syscallFixture';

describe('PSP MPEG stream controls', () => {
    for (const interpreted of [false, true]) {
        const backend = interpreted ? 'interpreter' : 'JavaScript JIT';
        it(`locates sections of the private MPEG frame header on the ${backend}`, () => {
            const {memory, call} = syscallFixture(interpreted);
            const frame = 0x08830001;
            memory.memset(frame, 0, 0x100);
            const section = (mode: number, address = frame) => call('sceMpeg', 0xC345DED2, address, mode);
            assert.equal(section(1), frame + 14);
            assert.equal(section(2), 0);
            assert.equal(section(3), 0);
            assert.equal(section(4), frame + 20);
            assert.equal(section(5), 0);
            assert.equal(section(8000), frame + 20);

            memory.sb(frame + 13, 1);
            assert.equal(section(3), frame + 20);
            assert.equal(section(4), frame + 84);
            memory.sb(frame + 13, 3);
            memory.sb(frame + 22, 1);
            memory.sb(frame + 23, 0x23);
            assert.equal(section(2), frame + 18);
            assert.equal(section(3), frame + 24);
            assert.equal(section(4), frame + 88);
            assert.equal(section(5), frame - 0x123);
            assert.equal(section(8000), frame + 24);
            assert.equal(section(0), 0);
            assert.equal(section(5, 0x00013ff8), 0);
        });
    }

    for (const backend of ['javascript', 'interpreter', 'wasm'] as const) {
        const interpreted = backend === 'interpreter';
        it(`decodes and drains a raw AVC context into Media Engine frame buffers on the ${backend}`, async () => {
            const file = await downloadFileAsync('data/pspautotests-disabled/tests/video/mpeg/test.pmf');
            const header = readPsmfHeader(file, file.byteLength)!;
            const program = new PsmfProgramReader(header.size, (offset, size) => file.slice(header.offset + offset, header.offset + offset + size));
            const reader = new PsmfVideoReader(program, header.video[0].id);
            const unit = (await reader.nextUnit())!;
            assert.ok(unit.length > 0);
            const emulator = new Emulator();
            emulator.cpuConfig.backend = backend;
            emulator.start();
            const {mediaEngine, threadManager} = emulator.context;
            const resumeScheduler = threadManager.pauseForSnapshot();
            try {
                const clock = threadManager.clock;
                const thread = threadManager.create('Video codec test', 0, 0x20, 0x2000);
                const {memory, call} = syscallFixture(interpreted, emulator.context, thread.state);
                const invoke = async (library: string, nid: number, ...args: number[]) => {
                    call(library, nid, ...args);
                    for (let attempt = 0; thread.waitingPromise && attempt < 120; attempt++) {
                        clock.advanceMicroseconds(40000);
                        while (clock.runDue()) { }
                        Microtask.execute();
                        await waitAsync(1);
                    }
                    assert.equal(thread.waitingPromise, null);
                    return thread.state.V0 >>> 0;
                };
                const context = 0x08830000, output = context + 0x100, pictures = context + 0x200;
                const copy = context + 0x400, records = context + 0x800, sei = context + 0x1000;
                const y = 0x08900000, cb = y + 0x40000, cr = cb + 0x10000;
                const input = mediaEngine.allocateMemory(unit.length);
                mediaEngine.writeLocalRam(input, unit);
                memory.sw(context + 16, output);
                memory.sw(context + 36, input);
                memory.sw(context + 44, pictures);
                memory.sw(context + 56, records);
                memory.sw(context + 80, sei);
                const codec = (nid: number, type = 0) => invoke('sceVideocodec', nid, context, type);
                const driver = (nid: number) => invoke('sceMeVideo_driver', nid, 1, context);
                const assertPlane = (pointer: number, expected: Uint8Array) => {
                    const actual = mediaEngine.readLocalRam(pointer, expected.length);
                    assert.ok(actual && actual.every((sample, index) => sample === expected[index]));
                };
                assert.equal(await codec(0xDBA273FA), 0xffffffff);
                assert.equal(await codec(0xC01EC829), 0);
                assert.equal(await codec(0x2D31F5B1), 0);
                assert.equal(await codec(0x17099F0A), 0);
                assert.equal(memory.lwu(context + 12), memory.lwu(context + 20) + 8);
                const setMemory = 0x745A7B7A, setMode = 0x893B32B1;
                const configure = (width: number, height: number, mode = 2) =>
                    memory.getPointerU32Array(context + 0x40, 16).set([width, height, mode, 0]);
                configure(480, 272);
                memory.sw(context + 8, 0x12345678);
                assert.equal(await codec(setMemory, 1), SceKernelErrors.ERROR_AVC_VIDEO_INVALID_VALUE);
                assert.equal(await codec(setMode, 1), SceKernelErrors.ERROR_AVC_VIDEO_INVALID_VALUE);
                memory.sw(context + 16, 0);
                assert.equal(await codec(setMode), SceKernelErrors.ERROR_PRIV_REQUIRED);
                memory.sw(context + 16, output);
                assert.equal(memory.lwu(context + 8), 0x12345678);
                const uncachedOutput = output | 0x40000000;
                memory.sw(uncachedOutput + 0x24, 0);
                memory.setDataCacheEnabled(true);
                try {
                    memory.sw(output + 0x24, 0x5a5a1234);
                    assert.equal(memory.lwu(uncachedOutput + 0x24), 0);
                    assert.equal(await codec(setMode), 0);
                    assert.equal(memory.lwu(uncachedOutput + 0x24), 0x5a5a1234);
                    assert.ok(memory.probeDataCache(output));
                } finally {
                    memory.setDataCacheEnabled(false);
                }
                assert.equal(memory.lwu(context + 8), 0);
                assert.equal(await invoke('sceMeVideo_driver', 0x6D68B223, 0, 3, context), 0);
                assert.equal(memory.lwu(context + 4), 0x78);
                assert.equal(await invoke('sceMeVideo_driver', 0x6D68B223, 0, 1, context), 0);
                memory.sw(context + 8, 0x12345678);
                assert.equal(await codec(setMemory), 0);
                assert.equal(memory.lwu(context + 8), 0);
                configure(481, 272);
                assert.equal(await codec(setMemory), SceKernelErrors.ERROR_AVC_VIDEO_INVALID_VALUE);
                configure(720, 576);
                assert.equal(await codec(setMemory), SceKernelErrors.ERROR_AVC_VIDEO_FATAL);

                assert.equal(await codec(0xDBA273FA), SceKernelErrors.ERROR_AVC_VIDEO_FATAL);
                memory.sw(context + 40, unit.length);
                assert.equal(await codec(0xDBA273FA), 0);
                assert.equal(await codec(0x627B7D42), 0);
                const decoded = memory.lwu(output + 32);
                assert.equal(memory.lwu(output + 8), 480);
                assert.equal(memory.lwu(output + 12), 272);
                assert.equal(await codec(0xA2F0564E), 0);
                assert.equal(decoded + memory.lwu(output + 32), 1);
                const width = memory.lwu(output + 8), height = memory.lwu(output + 12);
                assert.equal(width, header.video[0].width);
                assert.ok(height > 0);
                const frameAddress = memory.lwu(pictures);
                assert.ok(frameAddress > 0 && mediaEngine.isLocalRamRange(frameAddress, 64));
                assert.equal(memory.lwu(pictures + 32), 1);
                assert.equal(memory.lwu(pictures + 36), records);
                assert.equal(memory.lwu(pictures + 40), records + 0xa4);
                const lastSEI = memory.readBytes(sei, 0xa4);
                assert.ok(memory.readBytes(records, 0xa4).every((byte, index) => byte === lastSEI[index]));
                memory.sw(copy, width);
                memory.sw(copy + 4, height);
                for (const [index, plane] of [0, 2, 4, 6, 1, 3, 5, 7].entries()) memory.sw(copy + 12 + index * 4, memory.lwu(pictures + plane * 4));
                memory.sw(copy + 44, y);
                memory.sw(copy + 48, cb);
                memory.sw(copy + 52, cr);
                assert.equal(await invoke('sceVideocodec', 0xD95C24D5, copy, 0), 0);
                const luma = memory.readBytes(y, width * height);
                assert.ok(luma.some(pixel => pixel !== luma[0]));
                assert.equal(await codec(0xA2F0564E), 0);
                assert.equal(memory.lwu(output + 32), 0);
                const edram = memory.lwu(context + 20);
                assert.equal(await codec(0x307E6E1C), 0);
                assert.equal(memory.lwu(context + 20), 0);
                assert.equal(mediaEngine.allocateMemory(0x3c2c), edram);
                const releasedPictures = mediaEngine.allocateMemoryBlock(480 * 272 * 6, true);
                assert.equal(releasedPictures?.low, frameAddress);
                releasedPictures?.deallocate();
                assert.equal(await codec(0xDBA273FA), 0xffffffff);

                // This picture cannot be published into a smaller configured store.
                const inputInGameRam = 0x08a00000;
                memory.writeUint8Array(inputInGameRam, unit);
                memory.sw(context + 36, inputInGameRam);
                memory.sw(context + 40, unit.length);
                assert.equal(await codec(0xC01EC829), 0);
                assert.equal(await codec(0x17099F0A), 0);
                configure(128, 64);
                assert.equal(await codec(setMode), 0);
                assert.equal(await codec(0xDBA273FA), 0);
                assert.equal(await codec(0xA2F0564E), SceKernelErrors.ERROR_AVC_VIDEO_FATAL);
                assert.equal(await codec(0x307E6E1C), 0);

                memory.sw(context, 0x5a5a5a5a);
                assert.equal(await driver(0xC441994C), 0);
                assert.equal(memory.lwu(context), 0x5a5a5a5a);
                assert.equal(memory.lwu(context + 24), 0x264c);
                assert.equal(await driver(0xE8CD3C75), 0);
                memory.sw(context + 36, inputInGameRam);
                let accessUnit = unit;
                for (let attempt = 0; attempt < 8; attempt++) {
                    memory.writeUint8Array(inputInGameRam, accessUnit);
                    memory.sw(context + 40, accessUnit.length);
                    assert.equal(await driver(0x8768915D), 0);
                    if (memory.lwu(output + 60) === 2) break;
                    accessUnit = (await reader.nextUnit())!;
                }
                assert.equal(memory.lwu(output + 60), 2);
                assert.equal(memory.lwu(output + 48), width);
                assert.equal(memory.lwu(output + 52), height);
                assert.equal(memory.lwu(output + 96), width);
                assert.equal(memory.lwu(output + 100), width >> 1);
                assertPlane(memory.lwu(output + 84), luma);
                assertPlane(memory.lwu(output + 88), memory.readBytes(cr, width * height >> 2));
                assertPlane(memory.lwu(output + 92), memory.readBytes(cb, width * height >> 2));
                assert.equal(await driver(0x4D78330C), 0);
                assert.equal(await codec(0x307E6E1C, 1), 0);
            } finally {
                emulator.stop();
                resumeScheduler();
            }
        });

        it(`reads private MPEG streams, flushes a stream and changes AVC mode on the ${backend}`, async () => {
            const videoFile = new Uint8Array(await downloadFileAsync('data/pspautotests-disabled/tests/video/psmfplayer/test.pmf'));
            const file = new Uint8Array(videoFile.length + 7 * 2048);
            const header = new DataView(file.buffer);
            const streamOffset = new DataView(videoFile.buffer).getUint32(8);
            file.set(videoFile.subarray(0, streamOffset));
            const pcmData = Uint8Array.from({length: 160}, (_, index) => index ^ 0x5a);
            const userdata = [0x12, 0x34, 0x56, 0x78, 0x9a];
            const userdataHeader = [0, 0, 0, userdata.length + 4, 0xde, 0xad, 0xbe, 0xef];
            const writePrivatePacket = (sector: number, payload: number[], timestamp: number[] = []) => {
                const length = payload.length + timestamp.length + 3;
                file.set([0, 0, 1, 0xbd, length >> 8, length & 255, 0x80, timestamp.length ? 0x80 : 0,
                    timestamp.length, ...timestamp, ...payload], streamOffset + sector * 2048);
            };
            // Prepend one ATRAC access unit and a PCM unit split across two sectors.
            writePrivatePacket(0, [0, 0, 0, 0, 0x0f, 0xd0, ...new Uint8Array(14)]);
            writePrivatePacket(1, [0x10, 1, 0, 0, ...pcmData.subarray(0, 72)], [0x21, 0, 5, 0xbf, 0x21]);
            writePrivatePacket(2, [0x10, 1, 0xff, 0xff, ...pcmData.subarray(72)]);
            writePrivatePacket(3, [0x10, 0x11, 0, 4, 0xcc, 0xcc, 0xcc, 0xcc, ...pcmData, ...pcmData]);
            writePrivatePacket(4, [0x20, 0, ...userdataHeader, ...userdata], [0x21, 0, 5, 0xbf, 0x21]);
            writePrivatePacket(5, [0x21, 0, ...userdataHeader.slice(0, 5)], [0x21, 0, 5, 0xbf, 0x21]);
            writePrivatePacket(6, [0x21, 0, ...userdataHeader.slice(5), ...userdata]);
            file.set(videoFile.subarray(streamOffset), streamOffset + 7 * 2048);
            header.setUint32(12, header.getUint32(12) + 7 * 2048);
            header.setUint16(0x80, 4);
            header.setUint8(0x92, 0xbd);
            header.setUint16(0xa2, 0xbd10);
            header.setUint16(0xb2, 0xbd21);
            const emulator = new Emulator();
            emulator.cpuConfig.backend = backend;
            emulator.start();
            const {threadManager} = emulator.context;
            const resumeScheduler = threadManager.pauseForSnapshot();
            try {
                const thread = threadManager.create('MPEG stream controls', 0, 0x20, 0x2000);
                const {memory, call} = syscallFixture(interpreted, emulator.context, thread.state);
                const clock = threadManager.clock;
                thread.state.SP = thread.stackPartition.high - 0x80;
                const start = (nid: number, ...args: number[]) => {
                    while (clock.runDue()) { }
                    args.slice(4).forEach((value, index) => memory.sw(thread.state.SP + 16 + index * 4, value));
                    call('sceMpeg', nid, ...args);
                };
                const tick = () => {
                    if (thread.inCallback) CpuExecutor.executeAtPCAsync(thread.state);
                    if (thread.waitingPromise) clock.advanceMicroseconds(5000);
                    while (clock.runDue()) { }
                    Microtask.execute();
                };
                const result = () => {
                    assert.equal(thread.inCallback, false);
                    assert.equal(thread.waitingPromise, null);
                    return thread.state.V0 >>> 0;
                };
                const mpeg = (nid: number, ...args: number[]) => {
                    start(nid, ...args);
                    for (let step = 0; step < 16 && (thread.waitingPromise || thread.inCallback); step++) {
                        tick();
                    }
                    return result();
                };
                const handle = 0x08830000, ring = handle + 64, fileState = handle + 128;
                const audioAu = handle + 256, videoAu = audioAu + 32, offset = videoAu + 32;
                const videoOutput = offset + 8, videoStatus = videoOutput + 4;
                const pcmAu = handle + 512, pcmAttributes = pcmAu + 24, pcmOutput = pcmAu + 64;
                const dataAu = handle + 1024, dataHeader = dataAu + 24, dataOutput = dataAu + 64;
                const callback = 0x08840000, work = 0x08900000, ringData = 0x08920000, input = 0x08b00000;
                memory.writeUint8Array(input, file);
                new MipsAssembler().assembleToMemory(memory, callback, [
                    'li r7, 512', 'multu r5, r7', 'mflo r7', 'lw r8, 0(r6)', 'addu r2, r5, r0',
                    ':copy', 'beq r7, r0, done', 'nop', 'lw r9, 0(r8)', 'sw r9, 0(r4)',
                    'addiu r8, r8, 4', 'addiu r4, r4, 4', 'beq r0, r0, copy', 'addiu r7, r7, -1',
                    ':done', 'jr r31', 'sw r8, 0(r6)',
                ]);
                const capacity = 40;
                const ringBytes = mpeg(0xD7A29F46, capacity);
                assert.equal(mpeg(0x37295ED8, ring, capacity, ringData, ringBytes, callback, fileState), 0);
                assert.equal(mpeg(0xD8C5F121, handle, work, 0x10000, ring, 512, 0, 0), 0);
                assert.equal(mpeg(0x21FF80E4, handle, input, offset), 0);
                memory.sw(fileState, input + memory.lwu(offset));
                const atrac = mpeg(0x42560F23, handle, 1, 0);
                const video = mpeg(0x42560F23, handle, 0, 0);
                const pcm = mpeg(0x42560F23, handle, 2, 0);
                const data = mpeg(0x42560F23, handle, 3, 1);
                assert.equal(mpeg(0x167AFD9E, handle, pcmOutput, pcmAu), 0);
                assert.equal(mpeg(0x167AFD9E, handle, dataOutput, dataAu), 0);
                memory.memset(pcmOutput, 0xcc, 164);
                memory.memset(dataHeader, 0xcc, 8);
                memory.memset(dataOutput, 0xcc, 16);
                assert.equal(mpeg(0xB240A59E, ring, 2, capacity), 2);
                assert.equal(mpeg(0x8C1E027D, handle, pcm, pcmAu, pcmAttributes), SceKernelErrors.ERROR_MPEG_NO_DATA);
                assert.equal(memory.lbu(pcmOutput), 0xcc);
                assert.equal(mpeg(0xB240A59E, ring, 4, capacity), 4);
                assert.equal(mpeg(0x01977054, handle, data, dataAu, dataHeader), SceKernelErrors.ERROR_MPEG_NO_DATA);
                assert.equal(memory.lbu(dataOutput), 0xcc);
                assert.equal(memory.lbu(dataHeader), 0xcc);
                assert.equal(mpeg(0xB240A59E, ring, 24, capacity), 24);
                assert.equal(mpeg(0x01977054, handle, data, dataAu, dataHeader), 0);
                assert.equal(memory.getPointerU8Array(dataHeader, 8).join(), userdataHeader.join());
                assert.equal(memory.getPointerU8Array(dataOutput, userdata.length).join(), userdata.join());
                assert.equal(memory.lbu(dataOutput + userdata.length), 0xcc);
                assert.equal(memory.getPointerU32Array(dataAu, 24).join(), `0,90000,4294967295,4294967295,${dataOutput},${userdata.length}`);
                assert.equal(mpeg(0x01977054, handle, data, dataAu, 0), SceKernelErrors.ERROR_MPEG_NO_DATA);
                assert.equal(mpeg(0x8C1E027D, handle, pcm, pcmAu, pcmAttributes), 0);
                assert.equal(memory.getPointerU32Array(pcmAu, 24).join(), `0,90000,4294967295,4294967295,${pcmOutput},160`);
                assert.equal(memory.lwu(pcmAttributes), 1);
                assert.ok(memory.getPointerU8Array(pcmOutput, pcmData.length).every((byte, index) => byte === pcmData[index]));
                assert.equal(memory.lbu(pcmOutput + 160), 0xcc);
                assert.equal(mpeg(0xE1CE83A7, handle, pcm, pcmAu, 0), SceKernelErrors.ERROR_MPEG_INVALID_VALUE);
                memory.sw(pcmAu + 16, 0);
                assert.equal(mpeg(0x8C1E027D, handle, pcm, pcmAu, pcmAttributes), SceKernelErrors.ERROR_MPEG_INVALID_ADDR);
                memory.sw(pcmAu + 16, pcmOutput);
                memory.memset(pcmOutput, 0xcc, 160);
                assert.equal(mpeg(0x8C1E027D, handle, pcm, pcmAu, pcmAttributes), 0);
                assert.equal(memory.lwu(pcmAttributes), 0x11);
                assert.equal(memory.lwu(pcmAu), 0xffffffff);
                assert.ok(memory.getPointerU8Array(pcmOutput, pcmData.length).every((byte, index) => byte === pcmData[index]));
                assert.equal(mpeg(0x9DCFB7EA, handle, pcm, 1), 0);
                memory.memset(pcmOutput, 0xcc, 160);
                assert.equal(mpeg(0x8C1E027D, handle, pcm, pcmAu, pcmAttributes), 0);
                assert.equal(memory.lwu(pcmAu + 20), 160);
                assert.equal(memory.lbu(pcmOutput), 0xcc);
                assert.equal(mpeg(0x8C1E027D, handle, pcm, pcmAu, pcmAttributes), SceKernelErrors.ERROR_MPEG_NO_DATA);
                assert.equal(mpeg(0xE1CE83A7, handle, atrac, audioAu, 0), 0);
                assert.equal(mpeg(0xFE246728, handle, video, videoAu, 0), 0);
                const before = memory.getPointerU32Array(videoAu, 24).join();

                assert.equal(mpeg(0x500F0429, handle, 0), SceKernelErrors.ERROR_MPEG_INVALID_VALUE);
                assert.equal(mpeg(0x500F0429, handle, atrac), 0);
                assert.equal(mpeg(0xE1CE83A7, handle, atrac, audioAu, 0), SceKernelErrors.ERROR_MPEG_NO_DATA);
                assert.equal(mpeg(0x800C44DF, handle, audioAu, ringData - 0x4000, 0), SceKernelErrors.ERROR_AVCODEC_INVALID_DATA);
                assert.equal(mpeg(0xFE246728, handle, video, videoAu, 0), 0);
                assert.equal(memory.getPointerU32Array(videoAu, 24).join(), before);

                assert.equal(mpeg(0x234586AE, handle, video, 1), SceKernelErrors.ERROR_MPEG_INVALID_VALUE);
                assert.equal(mpeg(0x234586AE, handle, video, 2), 0);
                assert.equal(memory.lwu(video + 48) & 2, 2);
                assert.equal(mpeg(0xFE246728, handle, video, videoAu, 0), 0);
                assert.equal(mpeg(0x0E3C2E9D, handle, videoAu, 512, videoOutput, videoStatus), SceKernelErrors.ERROR_AVC_VIDEO_FATAL);
                assert.equal(mpeg(0x234586AE, handle, video, 0), 0);
                assert.equal(memory.lwu(video + 48) & 2, 0);

                const detail = handle + 1536, seiOutput = detail + 64, image = input + 0x80000;
                assert.equal(mpeg(0x37295ED8, ring, capacity, ringData, ringBytes, callback, fileState), 0);
                assert.equal(mpeg(0xD8C5F121, handle, work, 0x10000, ring, 512, 4, 0), 0);
                assert.equal(mpeg(0x21FF80E4, handle, input, offset), 0);
                memory.sw(fileState, input + memory.lwu(offset));
                const decodeStream = mpeg(0x42560F23, handle, 0, 0);
                const es = mpeg(0xA780CF7E, handle);
                assert.equal(mpeg(0x167AFD9E, handle, es, videoAu), 0);
                assert.equal(mpeg(0xB240A59E, ring, 30, capacity), 30);
                const decode = async () => {
                    assert.equal(mpeg(0xFE246728, handle, decodeStream, videoAu, 0), 0);
                    memory.sw(videoOutput, image);
                    start(0x0E3C2E9D, handle, videoAu, 512, videoOutput, videoStatus);
                    for (let step = 0; step < 500 && thread.waitingPromise; step++) {
                        tick();
                        await waitAsync(1);
                    }
                    assert.equal(result(), 0);
                };
                await decode();
                assert.equal(mpeg(0x6F314410, handle, seiOutput), 0);
                const sei = memory.lwu(seiOutput);
                assert.ok(sei >= work && sei + 0xa4 <= work + 0x10000);
                assert.equal(memory.lwu(sei), 7);
                assert.equal(memory.lwu(sei + 8), 90000);
                await decode();
                assert.equal(memory.lwu(videoStatus), 1);
                assert.equal(mpeg(0xAB0E9556, handle, 0, detail), 0);
                assert.equal(memory.lwu(detail + 8), 144);
                assert.equal(memory.lwu(detail + 12), 80);
                assert.equal(memory.lwu(detail + 32), 1);
                memory.memset(detail, 0xcc, 52);
                assert.equal(mpeg(0xAB0E9556, handle, 1, detail), SceKernelErrors.ERROR_AVC_VIDEO_INVALID_VALUE);
                assert.equal(memory.lwu(detail + 4), 0xcccccccc);
            } finally {
                emulator.stop();
                resumeScheduler();
            }
        });
    }
});
