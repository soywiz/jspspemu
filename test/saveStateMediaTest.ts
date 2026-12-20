import {findMp3Sync, Mp3Decoder, prepareMp3, readMp3Frame} from "../src/core/mp3";
import type {Mp3Frame} from "../src/core/mp3";
import {OpenH264Decoder} from "../src/core/openh264";
import {TestMemory} from "../src/core/memory";
import {decodeState, encodeState, prepareStateResources, StateBindings} from "../src/emu/persistent_state";
import {PsmfProgramReader, PsmfVideoReader, readPsmfHeader} from "../src/format/psmf";
import {downloadFileAsync} from "../src/global/async";
import {registerStateCallback} from "../src/global/state_callback";
import {Stream} from "../src/global/stream";
import {ArrayBufferUtils} from "../src/global/utils";
import {StorageVfs} from "../src/hle/vfs/vfs_storage";
import {MediaAvcContext} from "../src/hle/module/sceVideocodec";
import {SineWin} from "../src/me/MeUtils";
import {Atrac3Decoder, Atrac3Mode} from "../src/me/atrac3/Atrac3Decoder";
import {Atrac3plusDecoder} from "../src/me/atrac3plus/Atrac3plusDecoder";
import {Atrac3PlusUtil, AtracFileInfo} from "../src/me/atrac3plus/Atrac3PlusUtil";
import {assert, describe, it} from "./@microtest";

interface MovieInput {
    data: ArrayBuffer;
    base: number;
    available: number;
}

const readMovieInput = registerStateCallback('test.readMovieInput', (source: MovieInput, offset: number, size: number) => {
    const end = Math.min(offset + size, source.available);
    return end <= offset ? null : source.data.slice(source.base + offset, source.base + end);
});

function resumeDecoder<T extends object>(decoder: T) {
    const root: {decoder?: T} = {};
    const bindings = new StateBindings(root, {});
    root.decoder = decoder;
    const bytes = encodeState(root, bindings, 'media', 0, false);

    const next: {decoder?: T} = {};
    decodeState(bytes, new StateBindings(next, {}), 'media').restore();
    return next.decoder!;
}

describe('persistent media state', () => {
    it('resumes video demuxing after a split pack header and a save state', async () => {
        const data = await downloadFileAsync('data/pspautotests/tests/video/psmfplayer/test.pmf');
        const header = readPsmfHeader(data, data.byteLength)!;
        const source = {data, base: header.offset, available: 9};
        const track = header.video[0].id;
        const reader = new PsmfVideoReader(new PsmfProgramReader(header.size, readMovieInput(source)), track);
        assert.equal(await reader.nextFrame(), null);

        const saved = resumeDecoder({reader, source});
        saved.source.available = header.size;
        const expected = new PsmfVideoReader(new PsmfProgramReader(header.size,
            (offset, size) => data.slice(header.offset + offset, header.offset + offset + size)), track);
        for (let index = 0; index < 5; index++) {
            const actual = await saved.reader.nextFrame();
            const frame = await expected.nextFrame();
            assert.ok(actual && frame);
            assert.equal(actual?.endOffset, frame?.endOffset);
            assert.equal(actual!.bytes.length, frame!.bytes.length);
            assert.ok(actual!.bytes.every((value, offset) => value === frame!.bytes[offset]));
        }
    });

    it('resumes ATRAC3 synthesis with the same packet history', async () => {
        const data = await downloadFileAsync('data/pspautotests-disabled/tests/audio/audiocodec/atrac3_c0_mono.at3');
        const info = new AtracFileInfo();
        Atrac3PlusUtil.analyzeRiffFile(Stream.fromArrayBuffer(data), 0, data.byteLength, info);
        const decoder = new Atrac3Decoder(info.atracBytesPerFrame, Atrac3Mode.Mono);
        const render = (decoder: Atrac3Decoder, index: number) => {
            const packet = new Uint8Array(data, info.inputFileDataOffset + index * info.atracBytesPerFrame, info.atracBytesPerFrame);
            const pcm = new DataView(new ArrayBuffer(4096));
            assert.equal(decoder.decode(packet, pcm, 2), 0);
            return ArrayBufferUtils.hashFast(new Uint8Array(pcm.buffer));
        };
        for (let index = 0; index < 5; index++) render(decoder, index);
        const restored = resumeDecoder(decoder);
        for (let index = 5; index < 10; index++) assert.equal(render(restored, index), render(decoder, index));
    });

    it('restores ATRAC3plus history and synthesis windows in a cold worker', async () => {
        const data = await downloadFileAsync('data/pspautotests/tests/audio/atrac/sample.at3');
        const info = new AtracFileInfo();
        Atrac3PlusUtil.analyzeRiffFile(Stream.fromArrayBuffer(data), 0, data.byteLength, info);
        const decoder = new Atrac3plusDecoder();
        decoder.init(info.atracBytesPerFrame, 2, 2, 0);
        const render = (decoder: Atrac3plusDecoder, index: number) => {
            const packet = new Uint8Array(data, info.inputFileDataOffset + index * info.atracBytesPerFrame, info.atracBytesPerFrame);
            const pcm = Stream.fromSize(8192);
            assert.ok(decoder.decode({read8: offset => packet[offset]}, 0, packet.length, pcm) > 0);
            return ArrayBufferUtils.hashFast(pcm.toUInt8Array());
        };
        for (let index = 0; index < 5; index++) render(decoder, index);
        const root: {decoder?: Atrac3plusDecoder} = {};
        const bindings = new StateBindings(root, {});
        root.decoder = decoder;
        const bytes = encodeState(root, bindings, 'media', 0, false);
        const expected = Array.from({length: 5}, (_, i) => render(decoder, i + 5));

        // A newly started worker has never called init() on the saved decoder.
        const windows = [SineWin.ff_sine_64, SineWin.ff_sine_128];
        const original = windows.map(window => window.slice());
        try {
            for (const window of windows) window.fill(0);
            const next: typeof root = {};
            const resources = await prepareStateResources(bytes, 'media', new StorageVfs('media-test'));
            decodeState(bytes, new StateBindings(next, {}), 'media', resources.files).restore();
            expected.forEach((hash, i) => assert.equal(render(next.decoder!, i + 5), hash));
        } finally {
            windows.forEach((window, i) => window.set(original[i]));
        }
    });

    it('restores the native MP3 reservoir and synthesis memory', async () => {
        await prepareMp3();
        const data = new Uint8Array(await downloadFileAsync('data/pspautotests/tests/audio/mp3/sample.mp3'));
        const frames: Mp3Frame[] = [];
        for (let cursor = 0; cursor < data.length && frames.length < 10;) {
            const sync = findMp3Sync(data.subarray(cursor));
            if (sync < 0) break;
            const offset = cursor + sync;
            const frame = readMp3Frame(data, offset);
            if (frame && offset + frame.length <= data.length) frames.push(frame);
            cursor = offset + (frame?.length ?? 1);
        }
        assert.equal(frames.length, 10);
        const render = (decoder: Mp3Decoder, index: number) => {
            const pcm = Stream.fromSize(4608);
            decoder.decode(data, frames[index], pcm);
            return ArrayBufferUtils.hashFast(pcm.toUInt8Array());
        };
        const decoder = new Mp3Decoder();
        for (let index = 0; index < 5; index++) render(decoder, index);
        const restored = resumeDecoder(decoder);
        for (let index = 5; index < 10; index++) assert.equal(render(restored, index), render(decoder, index));
    });

    it('delivers zero-delay PSMF pictures immediately across a decoder restore', async () => {
        const data = await downloadFileAsync('data/pspautotests/tests/video/psmfplayer/test.pmf');
        const header = readPsmfHeader(data, data.byteLength)!;
        const reader = new PsmfVideoReader(new PsmfProgramReader(header.size,
            async (offset, size) => data.slice(header.offset + offset, header.offset + offset + size)), header.video[0].id);
        const codec = new MediaAvcContext(new TestMemory(0x20000), 0x10000);
        let decoder = await OpenH264Decoder.create();
        try {
            for (let index = 0; index < 3; index++) {
                const unit = (await reader.nextUnit())!.slice();
                // This fixture uses two seven-bit HRD delays. Change only dpb_output_delay from 2 to 0.
                const sei = unit.findIndex((byte, i) => byte === 6 && unit[i - 1] === 1 && unit[i + 1] === 1);
                assert.ok(sei >= 0);
                assert.equal(unit[sei + 4] & 0xfc, 8);
                unit[sei + 4] &= 3;
                const frame = codec.update(unit, decoder.decode(unit), () => decoder.flush());
                assert.ok(frame);
                const detail = Stream.fromSize(0x34);
                assert.equal(codec.copyDetail(detail), 0);
                assert.equal(detail.sliceFrom(4).readUInt32(), Number(index === 0));
                if (index === 0) {
                    const restored = resumeDecoder(decoder);
                    decoder.close();
                    decoder = restored;
                }
            }
            assert.equal(decoder.flush(), undefined);
        } finally {
            decoder.close();
        }
    });

    it('restores the reference pictures of an active AVC decoder', async () => {
        const data = await downloadFileAsync('data/pspautotests/tests/video/psmfplayer/test.pmf');
        const header = readPsmfHeader(data, data.byteLength)!;
        const reader = new PsmfVideoReader(new PsmfProgramReader(header.size,
            async (offset, size) => data.slice(header.offset + offset, header.offset + offset + size)), header.video[0].id);
        const decoder = await OpenH264Decoder.create();
        for (let index = 0; index < 6; index++) decoder.decode((await reader.nextUnit())!);
        const restored = resumeDecoder(decoder);
        try {
            let pictures = 0;
            for (let index = 0; index < 6; index++) {
                const unit = (await reader.nextUnit())!;
                const expected = decoder.decode(unit);
                const actual = restored.decode(unit);
                if (expected) pictures++;
                assert.equal(actual && ArrayBufferUtils.hashFast(actual.rgba), expected && ArrayBufferUtils.hashFast(expected.rgba));
            }
            assert.ok(pictures > 0);
        } finally {
            decoder.close();
            restored.close();
        }
    });
});
