import {MipsAssembler} from '../../src/core/cpu/cpu_assembler';
import {CpuExecutor} from '../../src/core/cpu/cpu_executor';
import {Emulator} from '../../src/emu/emulator';
import {readMp4BoxHeader, readMp4Tracks} from '../../src/format/mp4';
import {downloadFileAsync, waitAsync} from '../../src/global/async';
import {SceKernelErrors} from '../../src/hle/SceKernelErrors';
import {assert, describe, it} from '../@microtest';
import {syscallFixture} from './syscallFixture';

describe('PSP MP4 sample imports', () => {
    for (const backend of ['javascript', 'interpreter', 'wasm'] as const) {
        const interpreted = backend === 'interpreter';
        const cpu = {javascript: 'JavaScript JIT', interpreter: 'interpreter', wasm: 'WebAssembly'}[backend];
        it(`decodes length-prefixed AVC access units in hardware frame order on the ${cpu}`, async () => {
            const file = new Uint8Array(await downloadFileAsync('data/pspautotests-disabled/tests/video/mp4/hold/ref1.mp4'));
            let movie = file;
            while (movie.length) {
                const header = readMp4BoxHeader(movie);
                if (header.type === 'moov') {
                    movie = movie.subarray(header.headerSize, header.size);
                    break;
                }
                movie = movie.subarray(header.size || movie.length);
            }
            const {video: [track]} = readMp4Tracks(movie);
            const [sequence, picture] = track.parameterSets;
            assert.equal(track.samples.length, 60);
            const emulator = new Emulator();
            emulator.cpuConfig.backend = backend;
            emulator.start();
            const {threadManager} = emulator.context;
            const resumeScheduler = threadManager.pauseForSnapshot();
            try {
                const thread = threadManager.create('MPEG AVC NAL units', 0, 0x20, 0x2000);
                const {memory, call} = syscallFixture(interpreted, emulator.context, thread.state);
                thread.state.SP = thread.stackPartition.high - 0x80;
                const mpeg = (nid: number, ...args: number[]) => {
                    args.slice(4).forEach((value, index) => memory.sw(thread.state.SP + 16 + index * 4, value));
                    return call('sceMpeg', nid, ...args);
                };
                const settle = async () => {
                    for (let tick = 0; tick < 200 && thread.waitingPromise; tick++) {
                        threadManager.clock.advanceMicroseconds(30_000);
                        while (threadManager.clock.runDue()) { }
                        await waitAsync(0);
                    }
                    assert.equal(thread.waitingPromise, null);
                    return thread.state.V0 >>> 0;
                };
                const handle = 0x08830000, descriptor = handle + 0x40, au = descriptor + 0x40;
                const output = au + 0x40, status = output + 0x40, sps = handle + 0x1000, pps = sps + 0x100;
                const work = 0x08900000, es = 0x08a10000, sampleAddress = 0x08b00000, firstFrame = 0x08c00000;
                const stride = 512, frameBytes = 512 * 272 * 4;
                memory.writeUint8Array(sps, sequence);
                memory.writeUint8Array(pps, picture);
                for (let index = 0; index < 3; index++) memory.sw(output + index * 4, firstFrame + index * frameBytes);
                const readFrameNumber = (address: number) => {
                    const row = address + ((track.height >> 1) * stride * 4);
                    const barWidth = track.width / 8;
                    let frameNumber = 0;
                    for (let bit = 0; bit < 8; bit++) {
                        const green = memory.lbu(row + ((bit * barWidth + barWidth / 2) * 4) + 1);
                        frameNumber |= Number(green >= 128) << bit;
                    }
                    return frameNumber;
                };
                mpeg(0xD8C5F121, handle, work, mpeg(0xC132E22F, 1), 0, stride, 1, es - 0x10000);
                assert.equal(await settle(), 0);
                assert.equal(mpeg(0x167AFD9E, handle, es, au), 0);
                const prepare = () => mpeg(0x11F95CF1, handle, descriptor, au);
                assert.equal(prepare(), SceKernelErrors.ERROR_MPEG_INVALID_VALUE);
                memory.sw(au + 24, 0xA1B2C3D4);
                const loadSample = (index: number) => {
                    const sample = track.samples[index];
                    memory.writeUint8Array(sampleAddress, file.subarray(sample.offset, sample.offset + sample.size));
                    memory.getPointerU32Array(descriptor, 32).set([
                        sps, sequence.length, pps, picture.length, track.nalLengthSize, sampleAddress, sample.size, index ? 0 : 3,
                    ]);
                    return sample;
                };
                loadSample(0);
                memory.sw(descriptor + 24, 1);
                assert.equal(prepare(), SceKernelErrors.ERROR_MPEG_INVALID_VALUE);
                assert.equal(memory.lwu(au + 20), 0);

                const observed: number[] = [];
                for (let index = 0; index < track.samples.length; index++) {
                    const sample = loadSample(index);
                    assert.equal(prepare(), 0);
                    assert.equal(memory.getPointerU32Array(au, 24).join(), `0,0,0,0,${sampleAddress},${sample.size}`);
                    assert.equal(memory.lwu(au + 24), 0xA1B2C3D4);
                    mpeg(0x0E3C2E9D, handle, au | 0x40000000, stride, output, status);
                    assert.equal(await settle(), 0);
                    const count = memory.lwu(status);
                    assert.equal(count, index < 3 ? 0 : 1);
                    if (count) observed.push(readFrameNumber(firstFrame));
                    assert.equal(memory.lwu(au + 20), 0);
                }
                assert.equal(mpeg(0x740FCCD1, handle, stride, output, status), 0);
                assert.equal(memory.lwu(status), 3);
                for (let index = 0; index < 3; index++) observed.push(readFrameNumber(firstFrame + index * frameBytes));
                assert.equal(observed.join(), Array.from({length: 60}, (_, index) => index).join());
                assert.equal(mpeg(0x740FCCD1, handle, stride, output, status), 0);
                assert.equal(memory.lwu(status), 0);

                mpeg(0x606A4649, handle);
                assert.equal(await settle(), 0);
                const ring = handle + 0x200, packets = handle + 0x2000, detail = handle + 0x300;
                assert.equal(mpeg(0x37295ED8, ring, 4, packets, mpeg(0xD7A29F46, 4), 0, 0), 0);
                mpeg(0xD8C5F121, handle, work, mpeg(0xC132E22F, 4), ring, stride, 4, es - 0x10000);
                assert.equal(await settle(), 0);
                assert.equal(mpeg(0x167AFD9E, handle, es, au), 0);
                const csc = detail + 0x40;
                const readDetail = () => {
                    memory.sw(detail, 0xA1B2C3D4);
                    assert.equal(mpeg(0xCF3547A2, handle, detail), 0);
                    const record = memory.lwu(detail);
                    assert.ok(memory.isValidRange(record, 96));
                    return record;
                };
                const convertDetailPicture = (record: number) => {
                    const info = memory.lwu(record + 16), planes = memory.lwu(record + 44);
                    assert.equal(memory.lwu(info + 8), track.width);
                    assert.equal(memory.lwu(info + 12), track.height);
                    assert.equal(memory.lwu(info + 32), 1);
                    assert.ok(memory.getPointerU32Array(planes, 32).every(address => address !== 0));
                    memory.getPointerU32Array(csc, 16).set([(track.height + 15) >> 4, (track.width + 15) >> 4, 0, 0]);
                    memory.getPointerU32Array(csc + 16, 32).set(memory.getPointerU32Array(planes, 32));
                    const target = firstFrame + frameBytes;
                    assert.equal(call('sceMpegbase', 0x91929A21, target, 0, stride, csc), 0);
                    return readFrameNumber(target);
                };
                const ringOutput: number[] = [];
                let record = 0;
                for (let index = 0; index < 5; index++) {
                    loadSample(index);
                    assert.equal(prepare(), 0);
                    mpeg(0x0E3C2E9D, handle, au, stride, output, status);
                    assert.equal(await settle(), 0);
                    if (!memory.lwu(status)) continue;
                    ringOutput.push(readFrameNumber(firstFrame));
                    assert.equal(mpeg(0x0F6C18D7, handle, detail), 0);
                    assert.equal(memory.lwu(detail + 8), track.width);
                    assert.equal(memory.lwu(detail + 12), track.height);
                    // The guest can retain the firmware's picture record across decodes.
                    record ||= readDetail();
                    assert.equal(convertDetailPicture(record), ringOutput[ringOutput.length - 1]);
                }
                assert.ok(ringOutput.length > 0);
                assert.equal(mpeg(0x740FCCD1, handle, stride, output, status), 0);
                if (memory.lwu(status)) {
                    ringOutput.push(readFrameNumber(firstFrame));
                    assert.equal(convertDetailPicture(record), ringOutput[ringOutput.length - 1]);
                }
                assert.equal(ringOutput.join(), '0,1,2,3,4');

                mpeg(0x4571CC64, handle);
                assert.equal(await settle(), 0);
                assert.equal(memory.lwu(memory.lwu(record + 16) + 32), 0);
                assert.equal(memory.lwu(memory.lwu(record + 44)), 0);
                const converted: number[] = [];
                for (let index = 0; index < 5; index++) {
                    loadSample(index);
                    assert.equal(prepare(), 0);
                    mpeg(0x0E3C2E9D, handle, au, stride, 0, status);
                    assert.equal(await settle(), 0);
                    if (memory.lwu(status)) converted.push(convertDetailPicture(readDetail()));
                }
                assert.equal(mpeg(0x740FCCD1, handle, stride, 0, status), 0);
                if (memory.lwu(status)) converted.push(convertDetailPicture(readDetail()));
                assert.equal(converted.join(), '0,1,2,3,4');
            } finally {
                emulator.stop();
                resumeScheduler();
            }
        });
        it(`reads MP4 sample timing and decodes AAC through guest file callbacks on the ${cpu}`, async () => {
            const bytes = new Uint8Array(await downloadFileAsync('data/pspautotests-disabled/tests/video/mp4/hold/ref3b2.mp4'));
            const emulator = new Emulator();
            emulator.cpuConfig.backend = backend;
            emulator.start();
            const {threadManager} = emulator.context;
            const resumeScheduler = threadManager.pauseForSnapshot();
            try {
                const thread = threadManager.create('MP4 file reader', 0, 0x20, 0x2000);
                const {memory, call} = syscallFixture(interpreted, emulator.context, thread.state);
                thread.state.SP = thread.stackPartition.high - 0x80;
                const file = 0x08a00000, scratch = file - 0x1000, seek = 0x08840000, read = seek + 32;
                const callbackArgs = seek + 512, fileState = callbackArgs + 16, movie = fileState + 16;
                const track = movie + 16, au = track + 256, info = au + 64;
                memory.writeUint8Array(file, bytes);
                memory.getPointerU32Array(fileState, 12).set([file, bytes.length, 0]);
                memory.getPointerU32Array(callbackArgs, 16).set([fileState, 0, seek, read]);
                const assembler = new MipsAssembler();
                assembler.assembleToMemory(memory, seek, ['sw r6, 8(r4)', 'jr r31', 'addu r2, r6, r0']);
                assembler.assembleToMemory(memory, read, [
                    'lw r8, 8(r4)', 'lw r9, 4(r4)', 'subu r9, r9, r8', 'sltu r10, r6, r9',
                    'beq r10, r0, countReady', 'nop', 'addu r9, r6, r0',
                    ':countReady', 'lw r10, 0(r4)', 'addu r10, r10, r8', 'addu r8, r8, r9', 'sw r8, 8(r4)', 'addu r2, r9, r0',
                    ':copy', 'beq r9, r0, done', 'nop', 'lbu r11, 0(r10)', 'sb r11, 0(r5)',
                    'addiu r10, r10, 1', 'addiu r5, r5, 1', 'beq r0, r0, copy', 'addiu r9, r9, -1',
                    ':done', 'jr r31', 'nop',
                ]);
                const mp4 = (nid: number, ...args: number[]) => {
                    const clock = threadManager.clock;
                    while (clock.runDue()) { }
                    args.slice(4).forEach((value, index) => memory.sw(thread.state.SP + 16 + index * 4, value));
                    call('sceMp4', nid, ...args);
                    for (let step = 0; step < 256 && thread.inCallback; step++) CpuExecutor.executeAtPCAsync(thread.state);
                    assert.equal(thread.inCallback, false);
                    return thread.state.V0 >>> 0;
                };
                const timestamp = info + 48;
                const findSample = (ticks: number, high = 0) => {
                    memory.sw(timestamp, high);
                    memory.sw(timestamp + 4, ticks);
                    return mp4(0xB4B400D1, movie, track, timestamp);
                };
                assert.equal(mp4(0x68651CBC), 0);
                assert.equal(mp4(0x113E9E7B, movie), SceKernelErrors.ERROR_MP4_INVALID_VALUE);
                assert.equal(mp4(0xB1221EE7, movie, callbackArgs, scratch, 512), 0);
                assert.equal(mp4(0x113E9E7B, movie), 0); // This fixture only has track end markers.
                assert.equal(mp4(0x7ADFD01C, movie, 0x11, 0, 0, track), 0);
                assert.equal(mp4(0x131BDE57, movie, scratch, au), 0);
                assert.equal(memory.getPointerU32Array(au, 24).join(), `4294967295,4294967295,4294967295,4294967295,${scratch},0`);

                memory.sw(info + 40, 0xAABBCCDD);
                assert.equal(mp4(0xD8250B75, movie, track, 1), 0);
                assert.equal(findSample(3002), SceKernelErrors.ERROR_MP4_INVALID_SAMPLE_NUMBER);
                assert.equal(findSample(3003), 0);
                assert.equal(findSample(6006), 2);
                assert.equal(findSample(9008), 2);
                assert.equal(findSample(9009), 1);
                assert.equal(findSample(18018), 3);
                assert.equal(findSample(183183), SceKernelErrors.ERROR_MP4_INVALID_SAMPLE_NUMBER);
                assert.equal(findSample(9009, 1), SceKernelErrors.ERROR_MP4_INVALID_SAMPLE_NUMBER);
                assert.equal(mp4(0xB4B400D1, movie, track, 0), SceKernelErrors.ERROR_MP4_INVALID_VALUE);
                assert.equal(mp4(0xB4B400D1, movie, track, timestamp + 1), SceKernelErrors.ERROR_MP4_INVALID_VALUE);
                assert.equal(mp4(0xB4B400D1, movie, track + 4, timestamp), SceKernelErrors.ERROR_MP4_INVALID_VALUE);
                assert.equal(mp4(0xF7C51EC1, movie, track, -1, info), 0);
                assert.equal(memory.getPointerU32Array(info, 40).join(), '1,64,3936,0,3003,0,0,3003,0,9009');
                assert.equal(memory.lwu(info + 40), 0xAABBCCDD);
                assert.equal(mp4(0xF7C51EC1, movie, track, 0, info), 0);
                assert.equal(memory.getPointerU32Array(info, 40).join(), '0,1512,2401,0,3003,0,0,0,0,3003');
                assert.equal(mp4(0xF7C51EC1, movie, track, 999, info), SceKernelErrors.ERROR_MP4_INVALID_SAMPLE_NUMBER);
                assert.equal(mp4(0x74A1CA3E, movie, track, 0, 4), 0);
                assert.equal(mp4(0x74A1CA3E, movie, track, 1, 0), 0);
                assert.equal(mp4(0x74A1CA3E, movie, track, 1, 4), SceKernelErrors.ERROR_MP4_INVALID_SAMPLE_NUMBER);

                const bufferSize = mp4(0xBCA9389C, 0x11, 2, 2048, 0, 512);
                assert.equal(mp4(0x9C8F4FC1, movie, track, scratch - 0x4000, bufferSize, 2, 2048, 0, 512), 0);
                assert.equal(mp4(0x31BCD7E0, movie, track, 1), 1);
                assert.equal(findSample(6006), 2);
                assert.equal(mp4(0x503A3CBA, movie, track, au, info), 0);
                assert.equal(memory.getPointerU32Array(info, 40).join(), '1,64,3936,0,3003,0,0,3003,0,9009');
                assert.equal(memory.getPointerU32Array(au, 16).join(), '0,9009,0,3003');
                assert.equal(mp4(0x538C2057, movie), 0);

                const audioMovie = new Uint8Array(await downloadFileAsync('data/pspautotests-disabled/tests/video/mp4/sample.mp4'));
                memory.writeUint8Array(file, audioMovie);
                memory.getPointerU32Array(fileState, 12).set([file, audioMovie.length, 0]);
                assert.equal(mp4(0xB1221EE7, movie, callbackArgs, scratch, 512), 0);
                assert.equal(mp4(0x5EB65F26, movie, 0x20), 1);
                assert.equal(mp4(0x7ADFD01C, movie, 0x20, 0, 0, track), 0);
                assert.equal(mp4(0x9CE6F5CF, movie, track, info), 0);
                assert.equal(memory.getPointerU32Array(info + 8, 12).join(), '432,44100,2');
                assert.equal(findSample(0), 0);
                assert.equal(findSample(2089), 0);
                assert.equal(findSample(2090), 1);
                assert.equal(findSample(902089), 431);
                assert.equal(findSample(902090), SceKernelErrors.ERROR_MP4_INVALID_SAMPLE_NUMBER);
                const audioBufferSize = mp4(0xBCA9389C, 0x20, 2, 2048, 0, 512);
                assert.equal(mp4(0x9C8F4FC1, movie, track, scratch - 0x4000, audioBufferSize, 2, 2048, 0, 512), 0);
                assert.equal(mp4(0x31BCD7E0, movie, track, 2), 2);
                const codec = info + 64, pcm = scratch - 0x8000;
                assert.equal(mp4(0x7663CB5C, codec, au, pcm, 1, 44100), SceKernelErrors.ERROR_MP4_AAC_DECODE_INIT_ERROR);
                assert.equal(mp4(0x10EE0D2C, codec), 0);
                assert.equal(mp4(0x131BDE57, movie, scratch, au), 0);
                assert.equal(mp4(0x5601A6F0, movie, track, au, info), 0);
                assert.equal(memory.getPointerU32Array(info, 40).join(), '0,297,10001,0,2090,0,0,0,0,0');
                assert.ok(memory.getPointerU8Array(scratch, 297).every((byte, index) => byte === audioMovie[10001 + index]));
                assert.equal(mp4(0x7663CB5C, codec, au, pcm, 1, 44100), 0);
                assert.equal(mp4(0x5601A6F0, movie, track, au, info), 0);
                assert.equal(memory.getPointerU32Array(info, 40).join(), '1,358,20394,0,2090,0,0,2090,0,2090');
                assert.equal(mp4(0x7663CB5C, codec, au, pcm, 0, 44100), 0);
                assert.ok(memory.getPointerU16Array(pcm, 4096).some(sample => sample !== 0));
                assert.equal(mp4(0x5601A6F0, movie, track, au, 0), SceKernelErrors.ERROR_MP4_NO_MORE_DATA);

                const secondCodec = codec + 4;
                memory.sw(secondCodec, 0xAABBCCDD);
                assert.equal(mp4(0x4ED4AB1E, 0), SceKernelErrors.ERROR_MP4_INVALID_VALUE);
                assert.equal(mp4(0x4ED4AB1E, 1), 0);
                assert.equal(mp4(0x4ED4AB1E, 2), SceKernelErrors.ERROR_MP4_ALREADY_INIT);
                assert.equal(mp4(0x10EE0D2C, secondCodec), SceKernelErrors.ERROR_MP4_NO_MEMORY);
                assert.equal(memory.lwu(secondCodec), 0xAABBCCDD);
                assert.equal(mp4(0x5D72B333, codec | 0x40000000), 0);
                assert.equal(mp4(0x5D72B333, codec), SceKernelErrors.ERROR_MP4_AAC_DECODE_INIT_ERROR);
                assert.equal(mp4(0x7663CB5C, codec, au, pcm, 0, 44100), SceKernelErrors.ERROR_MP4_AAC_DECODE_INIT_ERROR);
                assert.equal(mp4(0x10EE0D2C, secondCodec), 0);
                assert.equal(memory.lwu(secondCodec), 0);
                memory.memset(pcm, 0, 4096);
                assert.equal(mp4(0x7663CB5C, secondCodec, au, pcm, 0, 44100), 0);
                assert.ok(memory.getPointerU16Array(pcm, 4096).some(sample => sample !== 0));
                assert.equal(mp4(0x7D332394), 0);
                assert.equal(mp4(0x7663CB5C, secondCodec, au, pcm, 0, 44100), SceKernelErrors.ERROR_MP4_AAC_DECODE_INIT_ERROR);
                assert.equal(mp4(0x10EE0D2C, secondCodec), SceKernelErrors.ERROR_MP4_AAC_DECODE_INIT_ERROR);
                assert.equal(mp4(0x7D332394), SceKernelErrors.ERROR_MP4_NOT_INIT);
                assert.equal(mp4(0x4ED4AB1E, 2), 0);
                assert.equal(mp4(0x10EE0D2C, secondCodec), 0);
                assert.equal(mp4(0x10EE0D2C, codec), 0);
                assert.equal(mp4(0x10EE0D2C, secondCodec + 4), SceKernelErrors.ERROR_MP4_NO_MEMORY);
                memory.sw(au + 20, 0);
                assert.equal(mp4(0x7663CB5C, codec, au, pcm, 0, 44100), SceKernelErrors.ERROR_MP4_AAC_DECODE_ERROR);

                // Movie-level USMT from remuxing sample.mp4 with FFmpeg's PSP muxer and a title.
                const metadata = Buffer.from(
                    '000000ac7575696455534d5421d24fcebb88695cfac9c740000000944d544454' +
                    '0004000c0000000b55c40000021c00260000000415c70001004c006100760066' +
                    '00360032002e00310032002e003100300032000000260000000115c700010050' +
                    '0053005000200048004c0045002000700072006f006200650000003200000003' +
                    '55c400010032003000300036002f00300034002f00300031002000310031003a' +
                    '00310031003a003100310000', 'hex');
                let moovOffset = 0;
                let header = readMp4BoxHeader(audioMovie);
                while (header.type !== 'moov') {
                    moovOffset += header.size;
                    header = readMp4BoxHeader(audioMovie.subarray(moovOffset));
                }
                // Move moov to the end and preserve the original media offsets.
                const taggedMovie = new Uint8Array(audioMovie.length + header.size + metadata.length);
                taggedMovie.set(audioMovie);
                taggedMovie.set(audioMovie.subarray(moovOffset, moovOffset + header.size), audioMovie.length);
                taggedMovie.set(metadata, audioMovie.length + header.size);
                const taggedFields = new DataView(taggedMovie.buffer);
                taggedFields.setUint32(moovOffset + 4, 0x66726565); // free
                taggedFields.setUint32(audioMovie.length, header.size + metadata.length);
                const taggedHandle = movie + 4;
                const openTagged = () => {
                    memory.writeUint8Array(file, taggedMovie);
                    memory.getPointerU32Array(fileState, 12).set([file, taggedMovie.length, 0]);
                    assert.equal(mp4(0xB1221EE7, taggedHandle, callbackArgs, scratch, 512), 0);
                    assert.equal(mp4(0x5EB65F26, taggedHandle, 0x20), 1);
                };
                openTagged();
                assert.equal(mp4(0x113E9E7B, taggedHandle), 4);
                assert.equal(mp4(0x113E9E7B, movie), 0);
                assert.equal(mp4(0x538C2057, taggedHandle), 0);
                assert.equal(mp4(0x113E9E7B, taggedHandle), SceKernelErrors.ERROR_MP4_INVALID_VALUE);
                taggedFields.setUint16(taggedMovie.length - 50, 0xFFFF); // Truncated fourth record.
                openTagged();
                assert.equal(mp4(0x113E9E7B, taggedHandle), 3);
                assert.equal(mp4(0x538C2057, movie), 0);
                assert.equal(findSample(2090), SceKernelErrors.ERROR_MP4_INVALID_VALUE);
                assert.equal(mp4(0x9042B257), 0);
                assert.equal(mp4(0x113E9E7B, taggedHandle), SceKernelErrors.ERROR_MP4_INVALID_VALUE);
                assert.equal(mp4(0x7D332394), SceKernelErrors.ERROR_MP4_NOT_INIT);
            } finally {
                emulator.stop();
                resumeScheduler();
            }
        });
    }
});
