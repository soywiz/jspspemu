import {create as createMemory, TestMemory} from "../../src/core/memory";
import {Emulator} from "../../src/emu/emulator";
import {EmulatorContext} from "../../src/emu/context";
import {downloadFileAsync} from "../../src/global/async";
import {Stream} from "../../src/global/stream";
import {KernelClock} from "../../src/hle/manager/kernelclock";
import {Thread} from "../../src/hle/manager/thread";
import {sceAtrac3plus} from "../../src/hle/module/sceAtrac3plus";
import {SceKernelErrors} from "../../src/hle/SceKernelErrors";
import {Atrac3plusConstants} from "../../src/me/atrac3plus/Atrac3plusConstants";
import {Atrac3plusDecoder} from "../../src/me/atrac3plus/Atrac3plusDecoder";
import {Atrac3plusDsp} from "../../src/me/atrac3plus/Atrac3plusDsp";
import {ChannelUnitContext} from "../../src/me/atrac3plus/Atrac3PlusDtos";
import {assert, describe, it} from "../@microtest";
import {syscallFixture} from './syscallFixture';

describe('ATRAC entry lifecycle', () => {
    for (const backend of ['javascript', 'interpreter', 'wasm'] as const) {
        it(`shares the entry pool and returns its EDRAM to Audiocodec on ${backend}`, async () => {
            const emulator = new Emulator(createMemory());
            emulator.cpuConfig.backend = backend;
            emulator.start();
            const {context} = emulator;
            const {memory, threadManager} = context;
            const resume = threadManager.pauseForSnapshot();
            try {
                threadManager.clock.leaveIdle();
                threadManager.dispatchEnabled = false;
                const thread = threadManager.create('ATRAC entry', 0, 0x20, 0x2000);
                let fixture = syscallFixture(backend === 'interpreter', context, thread.state);
                const user = 'sceAtrac3plus', library = 'sceATRAC3plus_Library';
                const start = 0xD1F59FDB, end = 0xD5C28CC0, reinit = 0x132F1ECA, getId = 0x780F88D1;
                const at3plus = 0x1000, at3 = 0x1001;
                const codec = (nid: number, ...args: number[]) => fixture.call('sceAudiocodec', nid, ...args);
                const codecContext = 0x08830000;
                const reserveEdram = (bytes: number) => {
                    memory.sw(codecContext + 0x10, bytes);
                    return codec(0x3A20A200, codecContext, at3);
                };
                const releaseEdram = () => assert.equal(codec(0x29681260, codecContext), 0);
                assert.equal(reserveEdram(0x60000), 0);
                const base = memory.lwu(codecContext + 0xc);
                assert.equal(fixture.call(user, start, 0, 0), 1);
                releaseEdram();

                assert.equal(fixture.call(user, start, 0, 0), 0);
                assert.equal(fixture.call(library, start, 0, 0), 0);
                assert.equal(reserveEdram(0x1000), 0);
                assert.equal(memory.lwu(codecContext + 0xc), base + 0x19040);
                releaseEdram();
                assert.equal(reserveEdram(0x60000), SceKernelErrors.ERROR_OUT_OF_MEMORY);

                const active = fixture.call(user, getId, at3plus);
                assert.equal(active, 0);
                assert.equal(fixture.call(library, start, 0, 0), 1);
                assert.equal(fixture.call(user, reinit, 0, 0), SceKernelErrors.ERROR_BUSY);
                context.symbolLookup = {getSymbolAt: () => null};
                await emulator.saveState();
                assert.equal(fixture.call(library, end, 0, 0), 0);
                assert.equal(reserveEdram(0x60000), 0);
                assert.equal(memory.lwu(codecContext + 0xc), base);
                await emulator.loadState();
                fixture = syscallFixture(backend === 'interpreter', context, thread.state);
                assert.equal(reserveEdram(0x60000), SceKernelErrors.ERROR_OUT_OF_MEMORY);
                assert.equal(fixture.call(library, end, 0, 0), 0);
                assert.equal(fixture.call(user, end, 0, 0), 0);
                assert.equal(fixture.call(user, 0x61EB33F5, active), 0);
                assert.equal(reserveEdram(0x60000), 0);
                releaseEdram();

                assert.equal(fixture.call(user, reinit, 6, 0), 0);
                assert.equal(fixture.call(user, getId, at3plus), SceKernelErrors.ATRAC_ERROR_NO_ATRACID);
                assert.equal(fixture.call(library, start, 0, 0), 0);
                const ids = [fixture.call(user, getId, at3plus), fixture.call(user, getId, at3plus),
                    fixture.call(user, getId, at3), fixture.call(user, getId, at3)];
                for (const [index, id] of ids.entries()) {
                    assert.equal(id, index);
                    assert.equal(fixture.call(user, 0x61EB33F5, id), 0);
                }
                assert.equal(fixture.call(user, reinit, 0, 0), 0);
                assert.equal(reserveEdram(0x60000), 0);
                releaseEdram();

                assert.equal(fixture.call('sceUtility', 0x2A2B3DE0, 0x0300), 0);
                assert.equal(fixture.call('sceUtility', 0x2A2B3DE0, 0x0302), 0);
                assert.equal(fixture.call(user, start, 0, 0), 0);
                assert.equal(fixture.call('sceUtility', 0xE49BFE92, 0x0302), 0);
                assert.equal(reserveEdram(0x60000), 0);
                releaseEdram();
            } finally {
                resume();
                emulator.stop();
            }
        });
    }
});

describe('ATRAC3plus decoding', () => {
    function atracImports(emu: Emulator, thread: Thread) {
        const module = emu.context.moduleManager.getByName('sceAtrac3plus');
        emu.context.threadManager.dispatchEnabled = false;
        return (nid: number, ...args: number[]) => {
            args.forEach((value, i) => thread.state.setGPR(4 + i, value));
            const fn = module.getByNid(nid);
            assert.ok(fn, nid.toString(16));
            fn.call(emu.context, thread.state);
            return thread.state.V0 >>> 0;
        };
    }

    it('decodes tagged AA3 from both a complete file and a refilled ring', async () => {
        const riff = new Uint8Array(await downloadFileAsync('data/pspautotests-disabled/tests/audio/atrac/sample.at3'));
        const bytes = 376, file = new Uint8Array(96 + 4 * bytes);
        file.set([69, 65, 51, 0, 0, 96, 255, 255]); // EA3
        file.set([1, 0, 0x28, 0x2e], 32);
        file.set(riff.subarray(96, 96 + 4 * bytes), 96);
        const emu = new Emulator();
        emu.start();
        try {
            const {memory, threadManager} = emu.context;
            const base = 0x08810000, result = base + 4096;
            const thread = threadManager.create('AA3 playback', base, 0x20);
            const call = atracImports(emu, thread);
            const full = 0x5622b7c1, half = 0x5dd66588;
            memory.writeUint8Array(base, file);
            assert.equal(call(half, base, 200, 150, file.length), SceKernelErrors.ATRAC_ERROR_INCORRECT_READ_SIZE);
            assert.equal(call(full, base, 9, file.length, 0), 0x80631004);
            assert.equal(call(full, base, file.length, 90, 0), 0x80631004);
            for (const [offset, value, error] of [[6, 0, 0x80631003], [32, 2, 0x80631003], [34, 0x20, 0x80631005]]) {
                memory.sb(base + offset, value);
                assert.equal(call(full, base, file.length, file.length, 0), error);
                memory.sb(base + offset, file[offset]);
            }
            const tag = 10 + 129 + 16;
            memory.memset(base, 0, tag);
            memory.writeUint8Array(base, new Uint8Array([101, 97, 51, 4, 0, 0, 0, 0, 1, 1])); // ea3
            memory.writeUint8Array(base + tag, file.subarray(0, 96));
            assert.equal(call(full, base, tag + 96, tag + file.length, 0), 0x80631002);
            memory.sb(base + 3, 3);
            memory.sb(base + 9, 0x81);
            assert.equal(call(full, base, tag + 96, tag + file.length, 0), 0x80631003);
            memory.sb(base + 9, 1);
            const header = tag + 96;
            const streamed = call(half, base, header, header + bytes * 2, tag + file.length);
            assert.equal(streamed, 0);
            memory.writeUint8Array(base + 8192, file);
            const loaded = call(full, base + 8192, file.length, file.length, 0);
            assert.equal(loaded, 1);
            const decode = (id: number, frame: number) => {
                const pcm = Stream.fromSize(2048 * 4), out = Stream.fromSize(12);
                emu.context.atrac!.sceAtracDecodeData(id, pcm, out, out, out, thread);
                out.position = pcm.position = 0;
                assert.equal(out.readInt32(), frame === 0 ? 1680 : 2048);
                assert.equal(out.readInt32(), Number(frame === 2));
                return pcm.readInt16();
            };
            for (let frame = 0; frame < 3; frame++) {
                if (frame < 2) {
                    assert.equal(call(0x5d268707, streamed, result, result + 4, result + 8), 0);
                    const offset = memory.lwu(result + 8);
                    assert.equal(offset, header + 2 * bytes * frame);
                    assert.equal(memory.lwu(result + 4), 2 * bytes);
                    memory.writeUint8Array(memory.lwu(result), file.subarray(offset - tag, offset - tag + 2 * bytes));
                    assert.equal(call(0x7db31251, streamed, 2 * bytes), 0);
                }
                const sample = decode(loaded, frame);
                assert.equal(decode(streamed, frame), sample);
                if (frame === 2) assert.ok(Math.abs(sample - 484) <= 2);
            }
            // A joint stereo ATRAC3 file has a different frame-size encoding.
            file.set([0, 2, 0x20, 0x18], 32);
            memory.writeUint8Array(base, file.subarray(0, 96));
            const joint = call(half, base, 96, 96 + 2 * 192, 96 + 4 * 192);
            const track = emu.context.atrac!.getAtrac(joint);
            assert.equal(track.codec, 0x1001);
            assert.equal(track.info.atracBytesPerFrame, 192);
            assert.equal(track.info.atracCodingMode, 1);
            assert.equal(track.firstValidSample, 1093);
        } finally {
            emu.stop();
        }
    });

    it('reads a wrapped ATRAC packet after the guest completes an outstanding refill', async () => {
        const file = new Uint8Array(await downloadFileAsync('data/pspautotests-disabled/tests/audio/atrac/sample.at3'));
        const emu = new Emulator();
        emu.start();
        try {
            const {memory, threadManager} = emu.context;
            const thread = threadManager.create('ATRAC ring', 0x08810000, 0x20);
            const call = atracImports(emu, thread);
            const ring = 0x08810000, linear = ring + 0x10000, result = ring + 0x1000;
            const bytes = 376, tail = 76, capacity = 96 + bytes * 2 + tail;
            memory.writeUint8Array(ring, file.subarray(0, capacity));
            memory.writeUint8Array(linear, file);
            const streamed = call(0x0fae370e, ring, capacity, capacity);
            const loaded = call(0x7a20e7af, linear, file.length);
            assert.equal(streamed, 0);
            assert.equal(loaded, 1);
            const decode = (id: number) => {
                const out = Stream.fromSize(2048 * 4), info = Stream.fromSize(12);
                emu.context.atrac!.sceAtracDecodeData(id, out, info, info, info, thread);
                info.position = 0;
                const count = info.readInt32();
                assert.ok(count > 0);
                out.position = 0;
                return out.readBytes(count * 4);
            };
            const compareFrame = () => {
                const actual = decode(streamed), expected = decode(loaded);
                assert.equal(actual.length, expected.length);
                assert.equal(actual.findIndex((value, i) => value !== expected[i]), -1);
            };
            compareFrame();
            assert.equal(call(0x5d268707, streamed, result, result + 4, result + 8), 0);
            assert.equal(memory.lwu(result), ring + tail);
            assert.equal(memory.lwu(result + 8), capacity);
            const refill = bytes * 2 - tail;
            memory.memset(ring + tail, 0xff, refill);
            assert.equal(call(0x7db31251, streamed, refill), 0);
            memory.writeUint8Array(ring + tail, file.subarray(capacity, capacity + refill));
            compareFrame();
            compareFrame();
        } finally {
            emu.stop();
        }
    });

    it('decodes consecutive raw ATRAC3 and ATRAC3+ frames through the low-level imports', async () => {
        const emu = new Emulator();
        emu.start();
        try {
            const {memory, threadManager} = emu.context;
            const params = 0x08810000, source = params + 0x100, pcm = params + 0x2000;
            const consumed = params + 16, written = params + 20;
            const call = atracImports(emu, threadManager.create('atrac raw', params, 0x20));
            const init = 0x1575d64b, decode = 0x0c116e1b;
            assert.equal(call(init, -1, params), SceKernelErrors.ATRAC_ERROR_BAD_ATRACID);
            assert.equal(call(decode, -1, source, consumed, pcm, written), SceKernelErrors.ATRAC_ERROR_BAD_ATRACID);
            // Sampled signed PCM from FFmpeg's fourth frame, every 211 values.
            for (const track of [
                {file: 'sample', codec: 0x1000, channels: 2, bytes: 376, offset: 96, samples: 2048,
                    expected: [500, 8045, -6128, -5194, 3952, -173, -10707, 14529, 583, -7854]},
                {file: 'test_mono', codec: 0x1001, channels: 1, bytes: 152, offset: 80, samples: 1024,
                    expected: [-136, -1590, -305, -48, 154]},
            ]) {
                const file = new Uint8Array(await downloadFileAsync('data/pspautotests-disabled/tests/audio/atrac/' + track.file + '.at3'));
                const id = call(0x780f88d1, track.codec);
                const context = call(0x231fc6b7, id);
                assert.ok(context);
                const bytes = track.samples * track.channels * 2;
                memory.sw(params, track.channels);
                memory.sw(params + 4, track.channels);
                memory.sw(params + 8, 0);
                assert.equal(call(init, id, params), SceKernelErrors.ATRAC_ERROR_BAD_CODEC_PARAMS);
                memory.sw(params + 8, track.bytes);
                assert.equal(call(init, id, params), 0);
                assert.equal(memory.lbu(context + 128 + 21), 8);
                assert.equal(memory.lbu(context + 128 + 23), track.channels);
                assert.equal(memory.lhu(context + 128 + 24), track.bytes);
                assert.equal(call(0xeca32a99, id), SceKernelErrors.ATRAC_ERROR_IS_LOW_LEVEL);
                assert.equal(call(0x7db31251, id, 0), SceKernelErrors.ATRAC_ERROR_IS_LOW_LEVEL);
                assert.equal(call(0xb3b5d042, id, written), 0);
                assert.equal(memory.lwu(written), track.channels);
                memory.sw(consumed, -1);
                assert.equal(call(decode, id, source, consumed, pcm, 0), SceKernelErrors.ERROR_INVALID_POINTER);
                assert.equal(memory.lwu(consumed), 0xffffffff);
                for (let frame = 0; frame < 4; frame++) {
                    const start = track.offset + frame * track.bytes;
                    memory.getPointerU8Array(source, track.bytes).set(file.subarray(start, start + track.bytes));
                    memory.memset(pcm, 0x55, bytes + 4);
                    assert.equal(call(decode, id, source, consumed, pcm, written), 0);
                    assert.equal(memory.lwu(consumed), track.bytes);
                    assert.equal(memory.lwu(written), bytes);
                    assert.equal(memory.lwu(pcm + bytes), 0x55555555);
                }
                track.expected.forEach((expected, i) => {
                    const actual = memory.lh(pcm + 2 * i * 211);
                    // The existing AT3+ synthesis has 31/32 gain relative to FFmpeg.
                    // The mono AT3 decoder has opposite polarity on this fixture.
                    const reference = track.codec === 0x1000 ? expected * 31 / 32 : -expected;
                    assert.ok(Math.abs(actual - reference) <= 2, track.file + ' sample ' + i + ': ' + actual + ' vs ' + reference);
                });
                assert.equal(call(0x61eb33f5, id), 0);
            }
        } finally {
            emu.stop();
        }
    });

    it('wraps the initial phase and every step of a tonal wave across the sine table', () => {
        Atrac3plusDsp.initTables();
        const ctx = new ChannelUnitContext();
        ctx.channels[0].tonesInfo[0].numWavs = 1;
        ctx.wavesInfo.amplitudeMode = 1;
        Object.assign(ctx.wavesInfo.waves[0], {ampSf: 3, freqIndex: 511, phaseIndex: 8});
        const samples = new Float32Array(128);
        new Atrac3plusDsp().generateTones(ctx, 0, 0, samples, 0);
        for (let i = 0; i < samples.length; i++) {
            const tone = Math.sin(2 * Math.PI * (512 + (i - 128) * 511) / 2048);
            const window = (1 - Math.cos(2 * Math.PI * i / 256)) / 2;
            assert.ok(Math.abs(samples[i] - tone * window) < 1e-6);
        }
    });

    it('fades a tone at the end of the last four-sample group in the overlap', () => {
        Atrac3plusDsp.initTables();
        const ctx = new ChannelUnitContext();
        const previous = ctx.channels[0].tonesInfoPrev[0];
        previous.numWavs = 1;
        previous.currEnv.hasStopPoint = true;
        previous.currEnv.stopPos = 35;
        ctx.wavesInfoPrev.amplitudeMode = 1;
        Object.assign(ctx.wavesInfoPrev.waves[0], {ampSf: 3, phaseIndex: 8});
        const samples = new Float32Array(128);
        new Atrac3plusDsp().generateTones(ctx, 0, 0, samples, 0);
        assert.equal(samples[11], 1);
        assert.equal(samples[13], 0.5);
        assert.ok(samples.subarray(15).every(value => value === 0));
    });

    it('decodes MOut to one PCM channel through both trimmed and full frames', async () => {
        const context = new EmulatorContext();
        context.memory = new TestMemory(0x20000);
        const manager = {clock: new KernelClock(() => {})} as Thread['manager'];
        context.threadManager = manager;
        const thread = {state: {IC: false}, manager, delay: () => 0} as unknown as Thread;
        const atrac = new sceAtrac3plus(context);
        const address = 0x10000;
        const file = new Uint8Array(await downloadFileAsync('data/pspautotests-disabled/tests/audio/atrac/test_mono.at3'));
        context.memory.getPointerU8Array(address, file.length).set(file);
        const channels = (id: number) => {
            const result = Stream.fromSize(4);
            assert.equal(atrac.sceAtracGetOutputChannel(id, result), 0);
            result.position = 0;
            return result.readInt32();
        };
        assert.equal(atrac.sceAtracSetMOutHalfwayBuffer(-1, address, 3, 2, thread), SceKernelErrors.ATRAC_ERROR_BAD_ATRACID);
        assert.equal(atrac.sceAtracSetMOutHalfwayBufferAndGetID(address, 3, 2, thread), SceKernelErrors.ATRAC_ERROR_INCORRECT_READ_SIZE);
        assert.equal(atrac.sceAtracSetDataAndGetID(address, file.length, thread), 2);
        assert.equal(atrac.sceAtracSetMOutDataAndGetID(address, file.length, thread), 3);
        assert.equal(atrac.sceAtracSetMOutHalfwayBuffer(3, address, 2048, file.length, thread), 0);
        assert.equal(channels(2), 2);
        assert.equal(channels(3), 1);
        const decode = (id: number, stride: number) => {
            const out = Stream.fromSize(4100), info = Stream.fromSize(12);
            out.slice().readBytes(4100).fill(0xcc);
            assert.equal(atrac.sceAtracDecodeData(id, out, info, info, info, thread), 0);
            info.position = 0;
            const count = info.readInt32();
            assert.equal(out.position, count * stride);
            assert.equal(out.readUInt32(), 0xcccccccc);
            out.position = 0;
            return Array.from({length: count}, () => {
                const sample = out.readInt16();
                out.skip(stride - 2);
                return sample;
            });
        };
        for (let frame = 0; frame < 2; frame++) {
            const mono = decode(3, 2), stereo = decode(2, 4);
            assert.ok(frame === 0 ? mono.length > 0 && mono.length < 1024 : mono.length === 1024);
            assert.ok(mono.some(sample => sample !== 0));
            assert.equal(mono.join(), stereo.join());
        }
        assert.equal(atrac.sceAtracSetData(3, address, file.length, thread), 0);
        assert.equal(channels(3), 2);

        const stereo = new Uint8Array(await downloadFileAsync('data/pspautotests/tests/audio/atrac/sample.at3'));
        context.memory.getPointerU8Array(address, stereo.length).set(stereo);
        assert.equal(atrac.sceAtracSetMOutDataAndGetID(address, stereo.length, thread), SceKernelErrors.ATRAC_ERROR_NOT_MONO);
        assert.equal(atrac.sceAtracSetDataAndGetID(address, stereo.length, thread), 0);
        assert.equal(atrac.sceAtracSetMOutData(0, address, stereo.length, thread), SceKernelErrors.ATRAC_ERROR_NOT_MONO);
        assert.equal(channels(0), 1);
        const input = Stream.fromSize(4);
        assert.equal(atrac.sceAtracGetChannel(0, input), 0);
        input.position = 0;
        assert.equal(input.readInt32(), 2);
        assert.ok(decode(0, 2).length > 0);
    });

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
