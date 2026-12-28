import type {Memory} from '../../core/memory';

const stateWords = 624;
const contextBytes = (1 + stateWords) * 4;

export function getMt19937Context(memory: Memory, address: number) {
    if ((address & 3) || !memory.isValidRange(address, contextBytes)) return;
    return memory.getPointerU32Array(address, contextBytes);
}

function twistWord(state: Uint32Array, index: number) {
    const word = (state[index] & 0x80000000) | (state[(index + 1) % stateWords] & 0x7fffffff);
    state[index] = state[(index + 397) % stateWords] ^ (word >>> 1) ^ ((word & 1) ? 0x9908b0df : 0);
}

export function initMt19937(context: Uint32Array, seed: number) {
    const state = context.subarray(1);
    context[0] = 0;
    state[0] = seed;
    for (let index = 1; index < stateWords; index++) {
        const previous = state[index - 1];
        state[index] = Math.imul(1812433253, previous ^ (previous >>> 30)) + index;
    }
    for (let index = 0; index < stateWords; index++) twistWord(state, index);
}

export function nextMt19937(context: Uint32Array) {
    const state = context.subarray(1);
    const index = context[0] % stateWords;
    let value = state[index];
    twistWord(state, index);
    context[0] = (index + 1) % stateWords;
    value ^= value >>> 11;
    value ^= (value << 7) & 0x9d2c5680;
    value ^= (value << 15) & 0xefc60000;
    return (value ^ (value >>> 18)) >>> 0;
}
