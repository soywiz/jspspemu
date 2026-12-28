import {Emulator} from '../../src/emu/emulator';
import {downloadFileAsync} from '../../src/global/async';
import {Integer64} from '../../src/global/int64';
import {assert, describe, it} from '../@microtest';
import {syscallFixture} from './syscallFixture';

describe('PSP AAC streams', () => {
    for (const interpreted of [false, true]) {
        const backend = interpreted ? 'interpreter' : 'JavaScript JIT';
        it(`allocates a stream and decodes real ADTS frames through imports on the ${backend}`, async () => {
            const audio = new Uint8Array(await downloadFileAsync('data/pspautotests-disabled/tests/audio/audiocodec/aac_128k.aac'));
            const emulator = new Emulator();
            emulator.interpreted = interpreted;
            emulator.start();
            const {memoryManager, threadManager} = emulator.context;
            const resumeScheduler = threadManager.pauseForSnapshot();
            try {
                const thread = threadManager.create('AAC decode', 0, 0x20, 0x2000);
                // Reserve the guest program's import stubs before its AAC workspace is allocated.
                memoryManager.userPartition.allocateSet(0x1000, 0x08810000, 'AAC import stubs');
                const {memory, call} = syscallFixture(interpreted, emulator.context, thread.state);
                const clock = threadManager.clock;
                clock.leaveIdle();
                const runTimers = () => { while (clock.runDue()) { } };
                const aac = (nid: number, ...args: number[]) => {
                    runTimers();
                    return call('sceAac', nid, ...args);
                };
                const params = 0x08a00000, input = params + 0x1000, pcm = params + 0x4000;
                const output = params + 0x80;
                const firstStreamByte = 0x123;
                const audioBytes = 322 + 312 + 290;
                const free = memoryManager.userPartition.getTotalFreeMemory();
                const setup = memory.getPointerStream(params, 40)!;
                setup.writeInt64(Integer64.fromInt(firstStreamByte)).writeInt64(Integer64.fromInt(firstStreamByte + audioBytes));
                setup.writeUInt32(input).writeUInt32(8192).writeUInt32(pcm).writeUInt32(8192).writeUInt32(44100).writeUInt32(0);
                assert.equal(aac(0xE0C89ACA, params), 0x80691503);
                assert.equal(aac(0x5CFFC57C, 1), 0);
                assert.equal(memoryManager.userPartition.getTotalFreeMemory(), free - 0x19000);
                const handle = aac(0xE0C89ACA, params);
                assert.equal(handle, 0);
                assert.equal(aac(0xE0C89ACA, params), 0x80691201);
                assert.equal(aac(0x523347D9, handle), 0xFFFFFFFF);
                assert.equal(aac(0xBBDD6403, handle, 0), 0);
                assert.equal(aac(0x6DC7758A, handle), 2048);
                assert.equal(aac(0xD7C51541, handle), 1);
                const add = (offset: number, count: number) => {
                    assert.equal(aac(0x02098C69, handle, output, output + 4, output + 8), 0);
                    const destination = memory.lwu(output);
                    assert.equal(memory.lwu(output + 8), firstStreamByte + offset);
                    assert.ok(memory.lwu(output + 4) >= count);
                    assert.equal(destination, input + 1600 + offset);
                    memory.getPointerU8Array(destination, count).set(audio.subarray(offset, offset + count));
                    assert.equal(aac(0xAC6DCBE3, handle, count), 0);
                };
                add(0, 322);
                add(322, audioBytes - 322);
                assert.equal(aac(0xD7C51541, handle), 0);
                const decode = () => {
                    aac(0x7E4CFEE4, handle, output);
                    if (thread.waitingPromise) {
                        clock.advanceMicroseconds(5000);
                        runTimers();
                    }
                    return thread.state.V0 >>> 0;
                };
                assert.equal(decode(), 4096);
                assert.equal(memory.lwu(output), pcm);
                assert.equal(decode(), 4096);
                assert.equal(memory.lwu(output), pcm + 4096);
                assert.ok(memory.getPointerU16Array(pcm + 4096, 4096).some(sample => sample !== 0));
                assert.equal(decode(), 4096);
                assert.equal(memory.lwu(output), pcm);
                assert.equal(aac(0x506BF66C, handle), 3072);
                assert.equal(aac(0xD2DA2BBA, handle), 0);
                assert.equal(aac(0x506BF66C, handle), 0);
                assert.equal(aac(0xD7C51541, handle), 1);
                add(0, 322);
                assert.equal(decode(), 4096);
                assert.equal(memory.lwu(output), pcm);
                assert.equal(aac(0xBBDD6403, handle, 1), 0);
                add(322, audioBytes - 322);
                assert.equal(decode(), 4096);
                assert.equal(decode(), 4096);
                assert.equal(aac(0x523347D9, handle), 0);
                assert.equal(aac(0x506BF66C, handle), 0);
                assert.equal(aac(0xD7C51541, handle), 1);
                assert.equal(aac(0x33B8C009, handle), 0);
                assert.equal(aac(0x506BF66C, handle), 0x80691103);

                setup.sliceFrom(8).writeInt64(Integer64.fromInt(firstStreamByte + audio.length));
                assert.equal(aac(0xE0C89ACA, params), handle);
                assert.equal(aac(0xBBDD6403, handle, 0), 0);
                let offset = 0;
                for (let frame = 0; frame < 103; frame++) {
                    while (aac(0xD7C51541, handle) === 1) {
                        assert.equal(aac(0x02098C69, handle, output, output + 4, output + 8), 0);
                        const destination = memory.lwu(output), count = memory.lwu(output + 4);
                        assert.equal(memory.lwu(output + 8), firstStreamByte + offset);
                        assert.equal(destination, input + 1600 + offset % (8192 - 1600));
                        memory.getPointerU8Array(destination, count).set(audio.subarray(offset, offset + count));
                        assert.equal(aac(0xAC6DCBE3, handle, count), 0);
                        offset += count;
                    }
                    assert.equal(decode(), 4096);
                    assert.equal(aac(0x506BF66C, handle), (frame + 1) * 1024);
                }
                assert.equal(offset, audio.length);
                assert.equal(aac(0xD2DA2BBA, handle), 0);
                assert.equal(aac(0x02098C69, handle, output, 0, 0), 0);
                memory.memset(memory.lwu(output), 0, 7);
                assert.equal(aac(0xAC6DCBE3, handle, 7), 0);
                assert.equal(decode(), 0x80691401);
                assert.equal(aac(0x506BF66C, handle), 0);
                assert.equal(aac(0x23D35CAE), 0);
                assert.equal(memoryManager.userPartition.getTotalFreeMemory(), free);
                assert.equal(aac(0xD7C51541, handle), 0x80691503);
            } finally {
                emulator.stop();
                resumeScheduler();
            }
        });
    }
});
