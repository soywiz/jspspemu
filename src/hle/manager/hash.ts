import {BitUtils} from "../../global/math";
import {Stream} from "../../global/stream";
import {SceKernelErrors} from "../SceKernelErrors";

const BLOCK_BYTES = 64;
const HEADER_BYTES = 32;
const CONTEXT_BYTES = HEADER_BYTES + BLOCK_BYTES;
const REMAINING_OFFSET = 20;
const COMPUTED_OFFSET = 22;
const LENGTH_OFFSET = 24;
const WORD_RANGE = 0x100000000;
const INITIAL_WORDS = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476, 0xc3d2e1f0];

const MD5_CONSTANTS = Array.from({length: 64}, (_, i) => (Math.abs(Math.sin(i + 1)) * WORD_RANGE) | 0);
const MD5_SHIFTS = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21];

function compressMd5(state: Int32Array, block: DataView) {
    let [a, b, c, d] = state;
    for (let i = 0; i < 64; i++) {
        let word: number, mix: number;
        if (i < 16) {
            word = i;
            mix = (b & c) | (~b & d);
        } else if (i < 32) {
            word = (5 * i + 1) & 15;
            mix = (d & b) | (~d & c);
        } else if (i < 48) {
            word = (3 * i + 5) & 15;
            mix = b ^ c ^ d;
        } else {
            word = (7 * i) & 15;
            mix = c ^ (b | ~d);
        }
        const sum = a + mix + MD5_CONSTANTS[i] + block.getInt32(word * 4, true);
        const shift = MD5_SHIFTS[(i >>> 4) * 4 + (i & 3)];
        a = d;
        d = c;
        c = b;
        b = (b + BitUtils.rotr(sum, 32 - shift)) | 0;
    }
    state[0] += a;
    state[1] += b;
    state[2] += c;
    state[3] += d;
}

function compressSha1(state: Int32Array, block: DataView) {
    const words = new Int32Array(80);
    for (let i = 0; i < 16; i++) words[i] = block.getInt32(i * 4);
    for (let i = 16; i < 80; i++) {
        words[i] = BitUtils.rotr(words[i - 3] ^ words[i - 8] ^ words[i - 14] ^ words[i - 16], 31);
    }
    let [a, b, c, d, e] = state;
    for (let i = 0; i < 80; i++) {
        let mix: number, constant: number;
        if (i < 20) {
            mix = (b & c) | (~b & d);
            constant = 0x5a827999;
        } else if (i < 40) {
            mix = b ^ c ^ d;
            constant = 0x6ed9eba1;
        } else if (i < 60) {
            mix = (b & c) | (b & d) | (c & d);
            constant = 0x8f1bbcdc;
        } else {
            mix = b ^ c ^ d;
            constant = 0xca62c1d6;
        }
        const next = (BitUtils.rotr(a, 27) + mix + e + constant + words[i]) | 0;
        e = d;
        d = c;
        c = BitUtils.rotr(b, 2);
        b = a;
        a = next;
    }
    state[0] += a;
    state[1] += b;
    state[2] += c;
    state[3] += d;
    state[4] += e;
}

class PspHash {
    constructor(private words: number, private littleEndian: boolean,
                private compress: (state: Int32Array, block: DataView) => void) { }

    private contextView(pointer: Stream | null) {
        if (!pointer || pointer.length < CONTEXT_BYTES) return null;
        const bytes = pointer.sliceWithLength(0, CONTEXT_BYTES).readBytes(CONTEXT_BYTES);
        return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    }

    init(pointer: Stream | null) {
        const context = this.contextView(pointer);
        if (!context) return SceKernelErrors.ERROR_INVALID_POINTER;
        for (let i = 0; i < this.words; i++) context.setUint32(i * 4, INITIAL_WORDS[i], true);
        context.setUint32(REMAINING_OFFSET, 0, true);
        context.setUint32(LENGTH_OFFSET, 0, true);
        context.setUint32(LENGTH_OFFSET + 4, 0, true);
        return 0;
    }

    private readState(context: DataView) {
        return Int32Array.from({length: this.words}, (_, i) => context.getInt32(i * 4, true));
    }

    private writeState(context: DataView, state: Int32Array) {
        for (let i = 0; i < this.words; i++) context.setInt32(i * 4, state[i], true);
    }

    update(pointer: Stream | null, input: Stream | null, size: number) {
        const context = this.contextView(pointer);
        if (!context || (size > 0 && (!input || input === Stream.INVALID || input.available < size))) {
            return SceKernelErrors.ERROR_INVALID_POINTER;
        }
        let pending = context.getUint16(REMAINING_OFFSET, true);
        if (pending >= BLOCK_BYTES || context.getUint16(COMPUTED_OFFSET, true)) return SceKernelErrors.ERROR_INVALID_VALUE;
        if (!size) return 0;

        const source = input!.readBytes(size);
        const pendingBytes = new Uint8Array(context.buffer, context.byteOffset + HEADER_BYTES, BLOCK_BYTES);
        const state = this.readState(context);
        let offset = 0;
        while (offset < size) {
            // SHA-1 reads full input blocks in place. MD5 also writes them to the work buffer.
            if (!this.littleEndian && pending === 0 && size - offset >= BLOCK_BYTES) {
                this.compress(state, new DataView(source.buffer, source.byteOffset + offset, BLOCK_BYTES));
                offset += BLOCK_BYTES;
                continue;
            }
            const count = Math.min(BLOCK_BYTES - pending, size - offset);
            pendingBytes.set(source.subarray(offset, offset + count), pending);
            offset += count;
            pending += count;
            if (pending === BLOCK_BYTES) {
                this.compress(state, new DataView(pendingBytes.buffer, pendingBytes.byteOffset, BLOCK_BYTES));
                pending = 0;
            }
        }
        this.writeState(context, state);
        context.setUint16(REMAINING_OFFSET, pending, true);
        const total = context.getUint32(LENGTH_OFFSET, true) + size;
        context.setUint32(LENGTH_OFFSET, total, true);
        context.setUint32(LENGTH_OFFSET + 4, context.getUint32(LENGTH_OFFSET + 4, true) + Math.floor(total / WORD_RANGE), true);
        return 0;
    }

    result(pointer: Stream | null, output: Stream | null) {
        const context = this.contextView(pointer);
        if (!context || !output || output.available < this.words * 4) return SceKernelErrors.ERROR_INVALID_POINTER;
        const state = this.readState(context);
        if (!context.getUint16(COMPUTED_OFFSET, true)) {
            const pending = context.getUint16(REMAINING_OFFSET, true);
            if (pending >= BLOCK_BYTES) return SceKernelErrors.ERROR_INVALID_VALUE;
            const padding = new Uint8Array(pending < 56 ? BLOCK_BYTES : BLOCK_BYTES * 2);
            padding.set(new Uint8Array(context.buffer, context.byteOffset + HEADER_BYTES, pending));
            padding[pending] = 0x80;
            const length = context.getUint32(LENGTH_OFFSET, true);
            const highBits = (context.getUint32(LENGTH_OFFSET + 4, true) << 3) | (length >>> 29);
            const view = new DataView(padding.buffer);
            view.setUint32(padding.length - (this.littleEndian ? 8 : 4), length << 3, this.littleEndian);
            view.setUint32(padding.length - (this.littleEndian ? 4 : 8), highBits, this.littleEndian);
            for (let offset = 0; offset < padding.length; offset += BLOCK_BYTES) {
                this.compress(state, new DataView(padding.buffer, offset, BLOCK_BYTES));
            }
            this.writeState(context, state);
            context.setUint16(COMPUTED_OFFSET, 1, true);
        }
        for (const word of state) {
            if (this.littleEndian) output.writeInt32LE(word);
            else output.writeInt32BE(word);
        }
        return 0;
    }

    digest(input: Stream | null, size: number, output: Stream | null) {
        const context = Stream.fromArrayBuffer(new ArrayBuffer(CONTEXT_BYTES));
        this.init(context);
        return this.update(context, input, size) || this.result(context, output);
    }
}

export const md5Hash = new PspHash(4, true, compressMd5);
export const sha1Hash = new PspHash(5, false, compressSha1);
