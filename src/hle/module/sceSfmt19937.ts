import {Memory} from "../../core/memory";
import {EmulatorContext} from "../../emu/context";
import {Integer64} from "../../global/int64";
import {SFMT_WORDS, Sfmt19937} from "../../global/sfmt19937";
import {I32, I64, nativeFunction, U32} from "../utils";

const STATE_SIZE = (SFMT_WORDS + 1) * 4;

export class sceSfmt19937 {
    constructor(private context: EmulatorContext) {}

    private getState(address: number) {
        const memory = this.context.memory;
        if ((address & 3) || !memory.isValidRange(address, STATE_SIZE)) return undefined;
        return new Sfmt19937(memory.getPointerU32Array(address, STATE_SIZE));
    }

    @nativeFunction(0x161ACEB2, 500)
    @I32 sceSfmt19937InitGenRand(@U32 address: number, @U32 seed: number) {
        const state = this.getState(address);
        if (!state) return -1;
        state.initialize(seed);
        return 0;
    }

    @nativeFunction(0xDD5A5D6C, 500)
    @I32 sceSfmt19937InitByArray(@U32 address: number, @U32 input: number, @I32 count: number) {
        const memory = this.context.memory;
        const state = this.getState(address);
        if (!state || count <= 0 || (input & 3) || !memory.isValidRange(input, count * 4)) return -1;
        const seeds = memory.getPointerU32Array(input, count * 4);
        state.initializeByArray(this.overlaps(address, input, count * 4) ? seeds.slice() : seeds);
        return 0;
    }

    @nativeFunction(0xB33FE749, 500)
    @U32 sceSfmt19937GenRand32(@U32 address: number) {
        const state = this.getState(address);
        return state && state.index <= SFMT_WORDS ? state.next() : -1;
    }

    @nativeFunction(0xD5AC9F99, 500)
    @I64 sceSfmt19937GenRand64(@U32 address: number) {
        const state = this.getState(address);
        if (!state || (state.index & 1) || state.index > SFMT_WORDS) return Integer64.fromInt(-1);
        return Integer64.fromBits(state.next(), state.next());
    }

    private overlaps(state: number, buffer: number, size: number) {
        state &= Memory.MASK;
        buffer &= Memory.MASK;
        return state < buffer + size && buffer < state + STATE_SIZE;
    }

    private fillArray(address: number, output: number, words: number) {
        const memory = this.context.memory;
        const state = this.getState(address);
        const bytes = words * 4;
        if (!state || state.index !== SFMT_WORDS || words < SFMT_WORDS || (words & 3) || (output & 3) ||
            !memory.isValidRange(output, bytes) || this.overlaps(address, output, bytes)) return -1;
        state.fill(memory.getPointerU32Array(output, bytes));
        return 0;
    }

    @nativeFunction(0xDB025BFA, 500)
    @I32 sceSfmt19937FillArray32(@U32 address: number, @U32 output: number, @I32 count: number) {
        return this.fillArray(address, output, count);
    }

    @nativeFunction(0xEE2938C4, 500)
    @I32 sceSfmt19937FillArray64(@U32 address: number, @U32 output: number, @I32 count: number) {
        return this.fillArray(address, output, count * 2);
    }
}
