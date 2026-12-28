import {MipsAssembler} from '../../src/core/cpu/cpu_assembler';
import {CpuExecutor} from '../../src/core/cpu/cpu_executor';
import {Emulator} from '../../src/emu/emulator';
import {downloadFileAsync} from '../../src/global/async';
import {SceKernelErrors} from '../../src/hle/SceKernelErrors';
import {assert, describe, it} from '../@microtest';
import {syscallFixture} from './syscallFixture';

describe('PSP MP4 sample imports', () => {
    for (const interpreted of [false, true]) {
        const backend = interpreted ? 'interpreter' : 'JavaScript JIT';
        it(`reads MP4 sample timing and decodes AAC through guest file callbacks on the ${backend}`, async () => {
            const bytes = new Uint8Array(await downloadFileAsync('data/pspautotests-disabled/tests/video/mp4/hold/ref3b2.mp4'));
            const emulator = new Emulator();
            emulator.interpreted = interpreted;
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
                assert.equal(mp4(0x68651CBC), 0);
                assert.equal(mp4(0xB1221EE7, movie, callbackArgs, scratch, 512), 0);
                assert.equal(mp4(0x7ADFD01C, movie, 0x11, 0, 0, track), 0);
                assert.equal(mp4(0x131BDE57, movie, scratch, au), 0);
                assert.equal(memory.getPointerU32Array(au, 24).join(), `4294967295,4294967295,4294967295,4294967295,${scratch},0`);

                memory.sw(info + 40, 0xAABBCCDD);
                assert.equal(mp4(0xD8250B75, movie, track, 1), 0);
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
                memory.sw(au + 20, 0);
                assert.equal(mp4(0x7663CB5C, codec, au, pcm, 0, 44100), SceKernelErrors.ERROR_MP4_AAC_DECODE_ERROR);
                assert.equal(mp4(0x538C2057, movie), 0);
            } finally {
                emulator.stop();
                resumeScheduler();
            }
        });
    }
});
