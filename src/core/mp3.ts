import {Stream} from "../global/stream";
import {registerStatePrototype} from "../global/state_callback";

const native = require('@swf2es/native/mp3') as typeof import('@swf2es/native/mp3');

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
    private state?: Uint8Array;

    reset() { this.getDecoder().reset(); }

    decode(bytes: Uint8Array, frame: Mp3Frame, output: Stream) {
        const decoder = this.getDecoder();
        const samples = decoder.read(bytes.subarray(frame.offset, frame.offset + frame.length));
        const source = decoder.pcm;
        const channels = decoder.channels;
        for (let n = 0; n < samples; n++) {
            output.writeInt16(this.toPcm(source[n * channels]));
            output.writeInt16(this.toPcm(source[n * channels + channels - 1]));
        }
        return samples;
    }

    private getDecoder() {
        const current = mp3Decoders.get(this);
        if (current && current.pcm.buffer === this.state?.buffer) return current;
        const decoder = new native.Mp3Decoder();
        // The native decoder has fixed linear memory, including the MP3 bit reservoir and synthesis history.
        const state = new Uint8Array(decoder.pcm.buffer);
        if (this.state) state.set(this.state);
        this.state = state;
        mp3Decoders.set(this, decoder);
        return decoder;
    }

    private toPcm(sample: number) {
        return Math.max(-32768, Math.min(32767, Math.round(sample * 32768)));
    }
}

const mp3Decoders = new WeakMap<Mp3Decoder, InstanceType<typeof native.Mp3Decoder>>();
registerStatePrototype('mp3.Decoder', Mp3Decoder.prototype, prepareMp3);
