import {Sample} from "./audio";
import {MathUtils} from "../global/math";
import {registerStateTypes} from "../global/state_callback";

const clockPatterns = [0x55, 0x57, 0x77, 0x7f];

export class SasNoise {
    readonly hasMore = true;
    private readonly sample = new Sample(0, 0);
    private position = 0;
    private level = 0;

    constructor(public frequency: number) { }

    reset() {
        this.position = 0;
        this.level = 0;
    }

    getNextSample() {
        const range = this.frequency >>> 2;
        const eighth = Math.max(0, 14 - range);
        const frame = this.position++;
        const clock = clockPatterns[this.frequency & 3];
        const phase = (frame >>> eighth) & 7;
        const atEighth = (frame & ((1 << eighth) - 1)) === 0;
        if (range === 15 || (atEighth && (clock & (1 << phase)) !== 0)) {
            // Use the SPU's 16-bit noise feedback polynomial.
            const level = this.level;
            const bit = ((level >>> 15) ^ (level >>> 12) ^ (level >>> 11) ^ (level >>> 10) ^ 1) & 1;
            this.level = ((level << 1) | bit) & 0xffff;
        }
        const value = MathUtils.sextend16(this.level);
        return this.sample.set(value, value);
    }
}

registerStateTypes('hle.sas', {SasNoise});
