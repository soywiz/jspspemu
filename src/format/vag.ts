import "../emu/global";
import {Stream} from "../global/stream";
import {registerStateTypes} from "../global/state_callback";
import {MathUtils} from "../global/math";
import {Sample} from "../core/audio";
import type {SoundSource} from "../hle/module/sceSasCore";

// The Media Engine decodes all four predictor bits. The extra coefficients are observable on a PSP.
const predictors = [
    [0, 0], [60, 0], [115, -52], [98, -55], [122, -60], [0, 0], [0, 0], [52, 0],
    [55, -2], [60, -125], [0, 0], [0, -91], [0, 0], [2, -216], [125, -6], [0, -151],
];
const blockBytes = 16;
const blockSamples = 28;

class VagDecoder {
    private readonly decoded = new Int16Array(blockSamples);
    private readonly sample = new Sample(0, 0);
    private position = blockSamples;
    private nextBlock = 0;
    private loopStart = 0;
    private history1 = 0;
    private history2 = 0;
    private ended = false;

    constructor(private blocks: Stream, private loop: boolean, private sas: boolean) { }

    reset() {
        this.position = blockSamples;
        this.nextBlock = this.loopStart = 0;
        this.history1 = this.history2 = 0;
        this.ended = false;
    }

    get hasMore() { return !this.ended; }

    getNextSample() {
        if (this.position === blockSamples && !this.ended) this.decodeBlock();
        const value = this.ended ? 0 : this.decoded[this.position++];
        return this.sample.set(value, value);
    }

    private decodeBlock() {
        this.blocks.position = this.nextBlock * blockBytes;
        if (this.blocks.available < blockBytes) {
            this.ended = true;
            return;
        }
        const block = this.blocks.readBytes(blockBytes);
        const flags = block[1];
        if (flags === 7) {
            this.ended = true;
            return;
        }
        if (flags === 6) this.loopStart = this.nextBlock;
        this.nextBlock = flags === 3 && this.loop ? this.loopStart : this.nextBlock + 1;

        const shift = block[0] & 15;
        const [first, second] = predictors[block[0] >>> 4];
        for (let i = 0; i < blockSamples; i++) {
            const packed = block[2 + (i >>> 1)];
            const nibble = (packed >>> ((i & 1) * 4)) & 15;
            const input = (nibble << 28) >> (16 + shift);
            const recent = this.history1 * first;
            const older = this.history2 * second;
            const prediction = this.sas ? ((recent + older) >> 6) : Math.trunc(recent / 64) + Math.trunc(older / 64);
            const value = MathUtils.clamp(input + prediction, -32768, 32767);
            this.decoded[i] = value;
            this.history2 = this.history1;
            this.history1 = value;
        }
        this.position = 0;
    }
}

export class VagSoundSource implements SoundSource {
    private readonly decoder: VagDecoder;

    constructor(stream: Stream, loopCount: number, sasBlocks = false) {
        const blocks = sasBlocks ? stream : stream.sliceWithLength(Math.min(blockBytes, stream.length));
        this.decoder = new VagDecoder(blocks, loopCount > 0, sasBlocks);
    }

    static fromSasBlocks(blocks: Stream, loop: boolean) {
        return new VagSoundSource(blocks, Number(loop), true);
    }

    reset() { this.decoder.reset(); }
    get hasMore() { return this.decoder.hasMore; }
    getNextSample(): Sample { return this.decoder.getNextSample(); }
}

registerStateTypes('vag', {VagDecoder, VagSoundSource});
