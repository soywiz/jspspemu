import {MipsAssembler} from '../../src/core/cpu/cpu_assembler';
import {CpuExecutor} from '../../src/core/cpu/cpu_executor';
import {Emulator} from '../../src/emu/emulator';
import {downloadFileAsync, waitAsync} from '../../src/global/async';
import {Microtask} from '../../src/global/utils';
import {SceKernelErrors} from '../../src/hle/SceKernelErrors';
import {assert, describe, it} from '../@microtest';
import {syscallFixture} from './syscallFixture';

describe('PSP MPEG stream controls', () => {
    for (const interpreted of [false, true]) {
        const backend = interpreted ? 'interpreter' : 'JavaScript JIT';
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
            emulator.interpreted = interpreted;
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
