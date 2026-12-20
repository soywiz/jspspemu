import {TestMemory} from "../../src/core/memory";
import {EmulatorContext} from "../../src/emu/context";
import {Stream} from "../../src/global/stream";
import {KernelClock} from "../../src/hle/manager/kernelclock";
import {Thread} from "../../src/hle/manager/thread";
import {sceAtrac3plus} from "../../src/hle/module/sceAtrac3plus";
import {SceKernelErrors} from "../../src/hle/SceKernelErrors";
import {Atrac3plusConstants} from "../../src/me/atrac3plus/Atrac3plusConstants";
import {Atrac3plusDecoder} from "../../src/me/atrac3plus/Atrac3plusDecoder";
import {assert, describe, it} from "../@microtest";

describe('ATRAC3plus decoding', () => {
    it('uses separate playback and loop offsets from an extended fact chunk', () => {
        const context = new EmulatorContext();
        context.memory = new TestMemory(0x20000);
        const manager = {clock: new KernelClock(() => {})} as Thread['manager'];
        context.threadManager = manager;
        const thread = {state: {IC: false}, manager} as unknown as Thread;
        const atrac = new sceAtrac3plus(context);
        const address = 0x10000, headerSize = 132, dataSize = 57 * 744;
        const header = context.memory.getPointerStream(address, headerSize)!;
        const chunk = (name: string, size: number) => {
            header.writeString(name);
            return header.writeInt32(size);
        };
        chunk('RIFF', headerSize + dataSize - 8).writeString('WAVE');
        chunk('fmt ', 16).writeUInt16(0xfffe).writeUInt16(1)
            .writeInt32(44100).writeInt32(16021).writeUInt16(744).writeUInt16(0);
        chunk('fact', 12);
        const count = header.position;
        header.writeInt32(114170).writeInt32(2048).writeInt32(2232);
        chunk('smpl', 60);
        header.skip(28);
        header.writeInt32(1).writeInt32(0).writeInt32(1).writeInt32(0)
            .writeInt32(2232 + 100).writeInt32(2232 + 500).writeInt32(0).writeInt32(0);
        chunk('data', dataSize);
        const open = () => atrac.sceAtracSetHalfwayBufferAndGetID(address, headerSize, headerSize + dataSize, thread);
        assert.equal(open(), 0);
        const result = Stream.fromSize(16);
        assert.equal(atrac.sceAtracGetNextSample(0, result), 0);
        assert.equal(atrac.sceAtracGetSoundSample(0, result, result, result), 0);
        result.position = 0;
        assert.equal(result.readInt32(), 2048 - 368);
        assert.equal(result.readInt32(), 114169);
        assert.equal(result.readInt32(), 100);
        assert.equal(result.readInt32(), 500);
        header.sliceFrom(count).writeInt32(57 * 2048 - 2048 - 368 + 1);
        assert.equal(open(), SceKernelErrors.ATRAC_ERROR_BAD_CODEC_PARAMS);
    });

    it('rejects a frame containing multiple channel units without writing PCM', () => {
        const decoder = new Atrac3plusDecoder();
        const input = new Uint8Array(0x5c0);
        const pcm = Stream.fromSize(Atrac3plusConstants.ATRAC3P_FRAME_SAMPLES * 4);
        decoder.init(input.length, 2, 2, 0);

        // Zero bits encode mono channel units without a terminating unit.
        assert.equal(decoder.decode({read8: address => input[address]}, 0, input.length, pcm), Atrac3plusConstants.AT3P_ERROR);
        assert.equal(pcm.position, 0);
    });
});
