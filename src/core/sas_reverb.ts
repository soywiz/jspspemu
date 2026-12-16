import {MathUtils} from "../global/math";
import {registerStateTypes} from "../global/state_callback";

const enum Register {
    ApfDelay1, ApfDelay2, Iir, Comb1, Comb2, Comb3, Comb4, Wall,
    Apf1, Apf2, SameL, SameR, Comb1L, Comb1R, Comb2L, Comb2R,
    SameDelayL, SameDelayR, DiffL, DiffR, Comb3L, Comb3R, Comb4L, Comb4R,
    DiffDelayL, DiffDelayR, Apf1L, Apf1R, Apf2L, Apf2R,
}

// PSP presets, in register order, preceded by the size of the delay workspace.
// Recorded values from PPSSPP's Core/HW/SasReverb.cpp.
const echoRegisters = [0x18040,
    0x0003, 0x0003, 0x7fff, 0x7fff, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0x0009, 0, 0,
    0, 0x0009, 0x1fff, 0x1fff, 0x1ffe, 0x1ffe, 0x1ffe, 0x1ffe,
    0x1ffe, 0x1ffe, 0, 0, 0x0008, 0x0004];
const presets = [
    [0x26c0, // Room
        0x007d, 0x005b, 0x6d80, 0x54b8, 0xbed0, 0x0000, 0x0000, 0xba80,
        0x5800, 0x5300, 0x04d6, 0x0333, 0x03f0, 0x0227, 0x0374, 0x01ef,
        0x0336, 0x01b7, 0x0335, 0x01b6, 0x0334, 0x01b5, 0x0334, 0x01b5,
        0x0334, 0x01b5, 0x01b4, 0x0136, 0x00b8, 0x005c],
    [0x1f40, // Small studio
        0x0033, 0x0025, 0x70f0, 0x4fa8, 0xbce0, 0x4410, 0xc0f0, 0x9c00,
        0x5280, 0x4ec0, 0x03e4, 0x031b, 0x03a4, 0x02af, 0x0372, 0x0266,
        0x031c, 0x025d, 0x025c, 0x018e, 0x022f, 0x0135, 0x01d2, 0x00b7,
        0x018f, 0x00b5, 0x00b4, 0x0080, 0x004c, 0x0026],
    [0x4840, // Medium studio
        0x00b1, 0x007f, 0x70f0, 0x4fa8, 0xbce0, 0x4510, 0xbef0, 0xb4c0,
        0x5280, 0x4ec0, 0x0904, 0x076b, 0x0824, 0x065f, 0x07a2, 0x0616,
        0x076c, 0x05ed, 0x05ec, 0x042e, 0x050f, 0x0305, 0x0462, 0x02b7,
        0x042f, 0x0265, 0x0264, 0x01b2, 0x0100, 0x0080],
    [0x6fe0, // Large studio
        0x00e3, 0x00a9, 0x6f60, 0x4fa8, 0xbce0, 0x4510, 0xbef0, 0xa680,
        0x5680, 0x52c0, 0x0dfb, 0x0b58, 0x0d09, 0x0a3c, 0x0bd9, 0x0973,
        0x0b59, 0x08da, 0x08d9, 0x05e9, 0x07ec, 0x04b0, 0x06ef, 0x03d2,
        0x05ea, 0x031d, 0x031c, 0x0238, 0x0154, 0x00aa],
    [0xade0, // Hall
        0x01a5, 0x0139, 0x6000, 0x5000, 0x4c00, 0xb800, 0xbc00, 0xc000,
        0x6000, 0x5c00, 0x15ba, 0x11bb, 0x14c2, 0x10bd, 0x11bc, 0x0dc1,
        0x11c0, 0x0dc3, 0x0dc0, 0x09c1, 0x0bc4, 0x07c1, 0x0a00, 0x06cd,
        0x09c2, 0x05c1, 0x05c0, 0x041a, 0x0274, 0x013a],
    [0xf6c0, // Space
        0x033d, 0x0231, 0x7e00, 0x5000, 0xb400, 0xb000, 0x4c00, 0xb000,
        0x6000, 0x5400, 0x1ed6, 0x1a31, 0x1d14, 0x183b, 0x1bc2, 0x16b2,
        0x1a32, 0x15ef, 0x15ee, 0x1055, 0x1334, 0x0f2d, 0x11f6, 0x0c5d,
        0x1056, 0x0ae1, 0x0ae0, 0x07a2, 0x0464, 0x0232],
    echoRegisters, // Echo
    echoRegisters, // Delay
    [0x3c00, // Pipe
        0x0017, 0x0013, 0x70f0, 0x4fa8, 0xbce0, 0x4510, 0xbef0, 0x8500,
        0x5f80, 0x54c0, 0x0371, 0x02af, 0x02e5, 0x01df, 0x02b0, 0x01d7,
        0x0358, 0x026a, 0x01d6, 0x011e, 0x012d, 0x00b1, 0x011f, 0x0059,
        0x01a0, 0x00e3, 0x0058, 0x0040, 0x0028, 0x0014],
];

function clip(sample: number) { return MathUtils.clamp(sample, -32768, 32767); }

export class SasReverb {
    private preset = -1;
    private delay = 0;
    private feedback = 0;
    private workspace = new Int16Array(0);
    private registers = new Int16Array(30);
    private position = 0;

    get active() { return this.preset >= 0; }

    setPreset(preset: number) {
        if (preset === this.preset) return;
        this.preset = preset;
        this.position = 0;
        this.workspace = new Int16Array(this.active ? presets[preset][0] : 0);
        if (!this.active) return;
        this.registers.set(presets[preset].slice(1));
        this.updateEchoRegisters();
    }

    setParameters(delay: number, feedback: number) {
        this.delay = delay;
        this.feedback = feedback;
        this.updateEchoRegisters();
    }

    private updateEchoRegisters() {
        if (this.preset !== 6 && this.preset !== 7) return;
        const reg = this.registers;
        const delay = (this.delay + 1) * 16;
        reg[Register.Wall] = -(this.feedback << 8);
        reg[Register.SameL] = delay * 2 - reg[Register.ApfDelay1];
        reg[Register.SameR] = delay - reg[Register.ApfDelay2];
        reg[Register.Comb1L] = reg[Register.Comb1R] + delay;
        reg[Register.SameDelayL] = reg[Register.SameDelayR] + delay;
        reg[Register.Apf1L] = reg[Register.Apf2L] + delay;
        reg[Register.Apf1R] = delay + (reg[Register.Apf2L] >> 1);
    }

    private index(offset: number) {
        const size = this.workspace.length;
        const index = this.position + offset;
        if (index >= size) return index - size;
        if (index < 0) return index + size;
        return index;
    }

    private reflect(at: number, tap: number, input: number) {
        const previous = this.workspace[this.index(at - 1)];
        const reflected = this.workspace[this.index(tap)];
        const reg = this.registers;
        this.workspace[this.index(at)] = clip(input + ((reg[Register.Wall] * reflected) >> 15) +
            previous - ((reg[Register.Iir] * previous) >> 15));
    }

    private comb(channel: number) {
        const reg = this.registers;
        const sum = reg[Register.Comb1] * this.workspace[this.index(reg[Register.Comb1L + channel])] +
            reg[Register.Comb2] * this.workspace[this.index(reg[Register.Comb2L + channel])] +
            reg[Register.Comb3] * this.workspace[this.index(reg[Register.Comb3L + channel])] +
            reg[Register.Comb4] * this.workspace[this.index(reg[Register.Comb4L + channel])];
        return Math.floor(sum / 32768);
    }

    private allPass(at: number, delay: number, gain: number, signal: number) {
        const tap = this.index(at - delay);
        const dest = this.index(at);
        this.workspace[dest] = clip(signal - ((gain * this.workspace[tap]) >> 15));
        return this.workspace[tap] + ((this.workspace[dest] * gain) >> 15);
    }

    process(left: Int32Array, right: Int32Array, leftVolume: number, rightVolume: number) {
        if (!this.active) {
            for (let i = 0; i < left.length; i++) {
                left[i] = (clip(left[i]) * leftVolume) >> 12;
                right[i] = (clip(right[i]) * rightVolume) >> 12;
            }
            return;
        }

        const reg = this.registers;
        for (let i = 0; i < left.length; i += 2) {
            // The reverb consumes the second frame of each pair and places its output on the first.
            const inputL = clip(left[i + 1]) >> 2;
            const inputR = clip(right[i + 1]) >> 2;
            this.reflect(reg[Register.SameL], reg[Register.SameDelayL], inputL);
            this.reflect(reg[Register.SameR], reg[Register.SameDelayR], inputR);
            this.reflect(reg[Register.DiffL], reg[Register.DiffDelayR], inputL);
            this.reflect(reg[Register.DiffR], reg[Register.DiffDelayL], inputR);
            const combL = this.comb(0);
            const combR = this.comb(1);
            const apfL = this.allPass(reg[Register.Apf1L], reg[Register.ApfDelay1], reg[Register.Apf1], combL);
            const apfR = this.allPass(reg[Register.Apf1R], reg[Register.ApfDelay1], reg[Register.Apf1], combR);
            const wetL = this.allPass(reg[Register.Apf2L], reg[Register.ApfDelay2], reg[Register.Apf2], apfL);
            const wetR = this.allPass(reg[Register.Apf2R], reg[Register.ApfDelay2], reg[Register.Apf2], apfR);
            left[i] = clip((wetL * leftVolume) >> 11);
            right[i] = clip((wetR * rightVolume) >> 11);
            left[i + 1] = right[i + 1] = 0;
            this.position = (this.position + 1) % this.workspace.length;
        }
    }
}

registerStateTypes('hle.sas', {SasReverb});
