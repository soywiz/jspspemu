import {Stream} from "../global/stream";

// TypeScript 4.2 reads the declarations directly for this package's exported subpath.
const native = require('@swf2es/native/mp3') as typeof import('@swf2es/native/dist/mp3/index');

export const prepareMp3 = native.prepareMp3;
export const mp3Available = native.mp3Available;
export const maxMp3FrameBytes = 1441;

const mpeg1BitRates = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
const mpeg2BitRates = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];
const mpeg1SampleRates = [44100, 48000, 32000];

export interface Mp3Frame {
    offset: number;
    bitrate: number;
    frequency: number;
    channels: number;
    version: number;
    samples: number;
    length: number;
}

export function findMp3Sync(bytes: Uint8Array, limit = bytes.length) {
    for (let offset = 0; offset < limit && offset + 3 < bytes.length; offset++) {
        if (bytes[offset] === 0xff && (bytes[offset + 1] & 0xe0) === 0xe0) return offset;
    }
    return -1;
}

export function readMp3Frame(bytes: Uint8Array, offset: number): Mp3Frame | undefined {
    const flags = bytes[offset + 1];
    const rate = bytes[offset + 2];
    const version = (flags >>> 3) & 3;
    const mpeg1 = version === 3;
    const bitrate = (mpeg1 ? mpeg1BitRates : mpeg2BitRates)[rate >>> 4];
    const baseFrequency = mpeg1SampleRates[(rate >>> 2) & 3];
    if (((flags >>> 1) & 3) !== 1 || version === 1 || !bitrate || !baseFrequency) return undefined;

    const frequency = baseFrequency / (mpeg1 ? 1 : version === 2 ? 2 : 4);
    const channels = bytes[offset + 3] >>> 6 === 3 ? 1 : 2;
    const samples = mpeg1 ? 1152 : 576;
    const length = Math.floor(samples * 125 * bitrate / frequency) + ((rate >>> 1) & 1);
    return {offset, bitrate, frequency, channels, version, samples, length};
}

export class Mp3Decoder {
    private readonly decoder = new native.Mp3Decoder();

    reset() { this.decoder.reset(); }

    decode(bytes: Uint8Array, frame: Mp3Frame, output: Stream) {
        const samples = this.decoder.read(bytes.subarray(frame.offset, frame.offset + frame.length));
        const source = this.decoder.pcm;
        const channels = this.decoder.channels;
        for (let n = 0; n < samples; n++) {
            output.writeInt16(this.toPcm(source[n * channels]));
            output.writeInt16(this.toPcm(source[n * channels + channels - 1]));
        }
        return samples;
    }

    private toPcm(sample: number) {
        return Math.max(-32768, Math.min(32767, Math.round(sample * 32768)));
    }
}
