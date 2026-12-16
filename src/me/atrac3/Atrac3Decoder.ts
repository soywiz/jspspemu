/// <reference path="./carta3.d.ts" />

import {decode} from 'carta3';

export const enum Atrac3Mode { Stereo, JointStereo, Mono }
export const enum Atrac3FrameError { InvalidSoundUnit = 0x182, MissingJointStereoMarker = 0x183 }

export class Atrac3Decoder {
    static readonly samplesPerFrame = 1024;
    private readonly decodePacket?: ReturnType<typeof decode>;
    private readonly stereoPacket?: Uint8Array;

    constructor(readonly bytesPerFrame: number, readonly mode: Atrac3Mode) {
        const stereoBytes = mode === Atrac3Mode.Mono ? bytesPerFrame * 2 : bytesPerFrame;
        const bitrate = mode === Atrac3Mode.JointStereo ? (stereoBytes === 192 ? 66 : 0) :
            stereoBytes === 304 ? 105 : stereoBytes === 384 ? 132 : 0;
        if (!bitrate) return;
        this.decodePacket = decode({bitrateKbps: bitrate});
        // A mono PSP packet contains one independent unit. Use it for both decoder channels.
        if (mode === Atrac3Mode.Mono) this.stereoPacket = new Uint8Array(stereoBytes);
    }

    decode(frame: Uint8Array, output: DataView, channels: number) {
        if (!this.decodePacket || frame.length !== this.bytesPerFrame || (frame[0] & 0xfc) !== 0xa0) {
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
            pcm = this.decodePacket(packet);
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
