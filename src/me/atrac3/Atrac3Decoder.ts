/// <reference path="./carta3.d.ts" />

import type {AtracFileInfo} from '../atrac3plus/Atrac3PlusUtil';
import {BufferPool, decode} from 'carta3';
import type {DecoderState} from 'carta3';
import {registerStatePrototype} from '../../global/state_callback';

export const enum Atrac3Mode { Stereo, JointStereo, Mono }
export const enum Atrac3FrameError { InvalidSoundUnit = 0x182, MissingJointStereoMarker = 0x183 }

export function atrac3Mode(info: AtracFileInfo) {
    const size = info.atracBytesPerFrame;
    if (info.atracCodingMode === 1) return size === 192 ? Atrac3Mode.JointStereo : undefined;
    if (info.atracCodingMode !== 0) return undefined;
    if (size === 192 || size === 152) return Atrac3Mode.Mono;
    if (size === 384 || size === 304) return Atrac3Mode.Stereo;
}

const pipelines = new WeakMap<Atrac3Decoder, {history: DecoderState, decode: ReturnType<typeof decode>}>();

export class Atrac3Decoder {
    static readonly samplesPerFrame = 1024;
    private history?: DecoderState;
    private readonly bitrate: number;
    private readonly stereoPacket?: Uint8Array;

    constructor(readonly bytesPerFrame: number, readonly mode: Atrac3Mode) {
        const stereoBytes = mode === Atrac3Mode.Mono ? bytesPerFrame * 2 : bytesPerFrame;
        this.bitrate = mode === Atrac3Mode.JointStereo ? (stereoBytes === 192 ? 66 : 0) :
            stereoBytes === 304 ? 105 : stereoBytes === 384 ? 132 : 0;
        if (!this.bitrate) return;
        // A mono PSP packet contains one independent unit. Use it for both decoder channels.
        if (mode === Atrac3Mode.Mono) this.stereoPacket = new Uint8Array(stereoBytes);
    }

    private getPipeline() {
        const existing = pipelines.get(this);
        if (existing && existing.history === this.history) return existing.decode;
        const buffers = new BufferPool();
        const pipeline = decode({bitrateKbps: this.bitrate}, buffers);
        if (this.history) buffers.decoder.state = this.history;
        else this.history = buffers.decoder.state!;
        pipelines.set(this, {history: this.history, decode: pipeline});
        return pipeline;
    }

    decode(frame: Uint8Array, output: DataView, channels: number) {
        if (!this.bitrate || frame.length !== this.bytesPerFrame || (frame[0] & 0xfc) !== 0xa0) {
            return Atrac3FrameError.InvalidSoundUnit;
        }
        if (this.mode === Atrac3Mode.JointStereo) {
            let end = frame.length - 1;
            while (end > 1 && frame[end] === 0xf8) end--;
            if ((frame[end - 1] & 0x0c) !== 0x0c) return Atrac3FrameError.MissingJointStereoMarker;
        }
        const packet = this.stereoPacket ?? frame;
        if (this.stereoPacket) {
            packet.set(frame);
            packet.set(frame, frame.length);
        }
        let pcm: Float32Array[];
        try {
            pcm = this.getPipeline()(packet);
        } catch {
            return Atrac3FrameError.InvalidSoundUnit;
        }
        for (let sample = 0; sample < Atrac3Decoder.samplesPerFrame; sample++) {
            for (let channel = 0; channel < channels; channel++) {
                const value = Math.max(-32768, Math.min(32767, Math.round(pcm[channel][sample] * 32768)));
                output.setInt16((sample * channels + channel) * 2, value, true);
            }
        }
        return 0;
    }
}

registerStatePrototype('atrac3.Decoder', Atrac3Decoder.prototype);

// Only the decoder's committed history crosses frames. Carta3 rebuilds its scratch storage and pipeline on demand.
{
    const buffers = new BufferPool();
    decode({bitrateKbps: 66}, buffers);
    const state = buffers.decoder.state!;
    registerStatePrototype('atrac3.History', Object.getPrototypeOf(state));
    registerStatePrototype('atrac3.Header', Object.getPrototypeOf(state.header));
    registerStatePrototype('atrac3.Channel', Object.getPrototypeOf(state.channels[0]));
    registerStatePrototype('atrac3.GainPairs', Object.getPrototypeOf(state.channels[0].pairTables[0]));
}
