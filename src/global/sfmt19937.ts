export const SFMT_WORDS = 624;

function initializeWords(words: Uint32Array, seed: number) {
    words[0] = seed;
    for (let index = 1; index < SFMT_WORDS; index++) {
        const previous = words[index - 1];
        words[index] = Math.imul(1812433253, previous ^ (previous >>> 30)) + index;
    }
}

const SFMT_MASKS = [0xDFFFFFEF, 0xDDFECB7F, 0xBFFAFFFF, 0xBFFFFFF6];
const SFMT_OFFSET = 122 * 4;
const SEED_LAG = 11;
const SEED_MIDDLE = (SFMT_WORDS - SEED_LAG) >>> 1;

/** SFMT19937 stores its 128-bit lanes in little-endian word order. */
export class Sfmt19937 {
    private readonly words = this.context.subarray(0, SFMT_WORDS);

    constructor(private context: Uint32Array) {}

    get index() { return this.context[SFMT_WORDS]; }
    set index(value: number) { this.context[SFMT_WORDS] = value; }

    initialize(seed: number) {
        initializeWords(this.words, seed);
        this.setInitialIndex();
    }

    initializeByArray(seeds: Uint32Array) {
        const words = this.words;
        words.fill(0x8B8B8B8B);
        const mix = (value: number, factor: number) => Math.imul(value ^ (value >>> 27), factor);
        const initial = mix(words[0] ^ words[SEED_MIDDLE] ^ words[SFMT_WORDS - 1], 1664525);
        words[SEED_MIDDLE] += initial;
        words[SEED_MIDDLE + SEED_LAG] += initial + seeds.length;
        words[0] = initial + seeds.length;

        const rounds = Math.max(seeds.length, SFMT_WORDS - 1);
        for (let step = 0; step < rounds; step++) {
            const index = (step + 1) % SFMT_WORDS;
            const middle = (index + SEED_MIDDLE) % SFMT_WORDS;
            const lagged = (middle + SEED_LAG) % SFMT_WORDS;
            const last = step % SFMT_WORDS;
            const mixed = mix(words[index] ^ words[middle] ^ words[last], 1664525);
            const seeded = mixed + (seeds[step] ?? 0) + index;
            words[middle] += mixed;
            words[lagged] += seeded;
            words[index] = seeded;
        }

        for (let offset = 0; offset < SFMT_WORDS; offset++) {
            const last = (rounds + offset) % SFMT_WORDS;
            const index = (last + 1) % SFMT_WORDS;
            const middle = (index + SEED_MIDDLE) % SFMT_WORDS;
            const lagged = (middle + SEED_LAG) % SFMT_WORDS;
            const mixed = mix(words[index] + words[middle] + words[last], 1566083941);
            words[middle] ^= mixed;
            words[lagged] ^= mixed - index;
            words[index] = mixed - index;
        }
        this.setInitialIndex();
    }

    private setInitialIndex() {
        let parity = (this.words[0] & 1) ^ (this.words[3] & 0x13C9E684);
        for (let shift = 16; shift > 0; shift >>>= 1) parity ^= parity >>> shift;
        this.words[0] ^= (parity & 1) ^ 1;
        this.index = SFMT_WORDS;
    }

    private twistBlock(index: number) {
        const words = this.words;
        const ahead = (index + SFMT_OFFSET) % SFMT_WORDS;
        const penultimate = (index + SFMT_WORDS - 8) % SFMT_WORDS;
        const previous = (index + SFMT_WORDS - 4) % SFMT_WORDS;
        let carry = 0;
        for (let lane = 0; lane < 4; lane++) {
            const current = words[index + lane];
            const shiftedLeft = (current << 8) | carry;
            const shiftedRight = (words[penultimate + lane] >>> 8) | (lane < 3 ? words[penultimate + lane + 1] << 24 : 0);
            words[index + lane] = current ^ shiftedLeft ^ shiftedRight ^
                ((words[ahead + lane] >>> 11) & SFMT_MASKS[lane]) ^ (words[previous + lane] << 18);
            carry = current >>> 24;
        }
    }

    next() {
        if (this.index === SFMT_WORDS) {
            for (let index = 0; index < SFMT_WORDS; index += 4) this.twistBlock(index);
            this.index = 0;
        }
        const index = this.index;
        this.index = index + 1;
        return this.words[index];
    }

    fill(output: Uint32Array) {
        for (let offset = 0; offset < output.length; offset += 4) {
            const index = offset % SFMT_WORDS;
            this.twistBlock(index);
            output.set(this.words.subarray(index, index + 4), offset);
        }
        this.words.set(output.subarray(output.length - SFMT_WORDS));
        this.index = SFMT_WORDS;
    }
}
