// CHD writes its Huffman codes and map fields most significant bit first.
export class ChdBits {
    private position = 0;

    constructor(private readonly data: Uint8Array) { }

    peek(length: number) {
        let position = this.position;
        let value = 0;
        while (length > 0) {
            const available = 8 - (position & 7);
            const take = Math.min(available, length);
            const byte = this.data[position >>> 3] ?? 0;
            value = (value << take) | ((byte >>> (available - take)) & ((1 << take) - 1));
            position += take;
            length -= take;
        }
        return value >>> 0;
    }

    skip(length: number) {
        this.position += length;
        if (this.position > this.data.length * 8) throw new Error('Truncated CHD bitstream');
    }

    read(length: number) {
        const value = this.peek(length);
        this.skip(length);
        return value;
    }
}

class ChdHuffman {
    private readonly table: Uint16Array;

    constructor(lengths: Uint8Array, private readonly maxLength: number) {
        const starts = new Uint16Array(maxLength + 1);
        for (const length of lengths) {
            if (length > maxLength) throw new Error('Invalid CHD Huffman code length');
            if (length) starts[length]++;
        }
        // CHD assigns canonical codes starting with the longest codes.
        let start = 0;
        for (let length = maxLength; length > 0; length--) {
            const end = start + starts[length];
            if (end > 1 << length || (length > 1 && (end & 1))) throw new Error('Invalid CHD Huffman tree');
            starts[length] = start;
            start = end >>> 1;
        }
        this.table = new Uint16Array(1 << maxLength);
        for (let symbol = 0; symbol < lengths.length; symbol++) {
            const length = lengths[symbol];
            if (!length) continue;
            const shift = maxLength - length;
            const offset = starts[length]++ << shift;
            this.table.fill((symbol << 5) | length, offset, offset + (1 << shift));
        }
    }

    decode(bits: ChdBits) {
        const code = this.table[bits.peek(this.maxLength)];
        if (!code) throw new Error('Invalid CHD Huffman symbol');
        bits.skip(code & 31);
        return code >>> 5;
    }
}

export function readChdMapTree(bits: ChdBits) {
    const lengths = new Uint8Array(16);
    for (let symbol = 0; symbol < lengths.length;) {
        let length = bits.read(4);
        let count = 1;
        if (length === 1) {
            length = bits.read(4);
            if (length !== 1) count = bits.read(4) + 3;
        }
        if (symbol + count > lengths.length) throw new Error('Invalid CHD map Huffman run');
        lengths.fill(length, symbol, symbol + count);
        symbol += count;
    }
    return new ChdHuffman(lengths, 8);
}

export function inflateChdHuffman(input: Uint8Array, size: number) {
    const bits = new ChdBits(input);
    const smallLengths = new Uint8Array(24);
    smallLengths[0] = bits.read(3);
    for (let index = bits.read(3) + 1; index < smallLengths.length; index++) {
        const length = bits.read(3);
        if (length === 7) break;
        smallLengths[index] = length;
    }
    const smallTree = new ChdHuffman(smallLengths, 6);
    const lengths = new Uint8Array(256);
    let lastLength = 0;
    for (let index = 0; index < lengths.length;) {
        const value = smallTree.decode(bits);
        if (value) {
            lengths[index++] = lastLength = value - 1;
        } else {
            const shortRun = bits.read(3) + 2;
            const run = shortRun === 9 ? shortRun + bits.read(8) : shortRun;
            if (index + run > lengths.length) throw new Error('Invalid CHD Huffman run');
            lengths.fill(lastLength, index, index + run);
            index += run;
        }
    }
    const tree = new ChdHuffman(lengths, 16);
    const output = new Uint8Array(size);
    for (let index = 0; index < output.length; index++) output[index] = tree.decode(bits);
    return output;
}
