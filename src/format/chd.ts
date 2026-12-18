import {AsyncStream, BaseAsyncStream, BufferedAsyncStream} from '../global/stream';
import {ChdCodecs, chdCodecs} from './chd_codecs';
import {ChdBits, readChdMapTree} from './chd_huffman';

export const CHD_MAGIC = 'MComprHD';
const headerSize = 124;
const mapHeaderSize = 16;
const mapEntrySize = 12;
const sectorSize = 2048;
const maxHunkCount = 2 ** 21;
const cacheSize = 256 * 1024;

const enum HunkType {
    Stored = 4, Self, Parent, SmallRun, LargeRun, RepeatSelf, NextSelf,
}

const crcTable = Uint16Array.from({length: 256}, (_, byte) => {
    let crc = byte << 8;
    for (let index = 0; index < 8; index++) crc = ((crc << 1) ^ ((crc & 0x8000) ? 0x1021 : 0)) & 0xffff;
    return crc;
});

function crc16(data: Uint8Array) {
    let crc = 0xffff;
    for (const byte of data) crc = ((crc << 8) & 0xffff) ^ crcTable[(crc >>> 8) ^ byte];
    return crc;
}

function uint48(view: DataView, offset: number) {
    return view.getUint16(offset) * 0x100000000 + view.getUint32(offset + 2);
}

async function readExact(stream: AsyncStream, offset: number, length: number) {
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > stream.size - length) throw new Error('CHD range outside the file');
    const data = await stream.readChunkAsync(offset, length);
    if (data.byteLength !== length) throw new Error('Truncated CHD file');
    return data;
}

async function readCompressedMap(stream: AsyncStream, offset: number, hunkCount: number, hunkSize: number, codecs: string[]) {
    const header = new DataView(await readExact(stream, offset, mapHeaderSize));
    const length = header.getUint32(0);
    const lengthBits = header.getUint8(12);
    const selfBits = header.getUint8(13);
    if (!length || length > hunkCount * mapEntrySize + 64 || lengthBits > 24 || selfBits > 32) throw new Error('Invalid CHD map header');
    const bits = new ChdBits(new Uint8Array(await readExact(stream, offset + mapHeaderSize, length)));
    const tree = readChdMapTree(bits);
    const map = new DataView(new ArrayBuffer(hunkCount * mapEntrySize));
    let type = 0;
    for (let hunk = 0; hunk < hunkCount;) {
        const symbol = tree.decode(bits);
        let count = 1;
        if (symbol === HunkType.SmallRun) count = 3 + tree.decode(bits);
        else if (symbol === HunkType.LargeRun) count = 19 + (tree.decode(bits) << 4) + tree.decode(bits);
        else type = symbol;
        if (hunk + count > hunkCount) throw new Error('Invalid CHD map run');
        for (let index = 0; index < count; index++, hunk++) map.setUint8(hunk * mapEntrySize, type);
    }

    let dataOffset = uint48(header, 4);
    let lastSelf = 0;
    for (let entry = 0; entry < map.byteLength; entry += mapEntrySize) {
        const type = map.getUint8(entry);
        let hunkOffset: number, size = 0, crc = 0, storedType = type;
        if (type <= HunkType.Stored) {
            hunkOffset = dataOffset;
            size = type === HunkType.Stored ? hunkSize : bits.read(lengthBits);
            crc = bits.read(16);
            if ((type < HunkType.Stored && !codecs[type]) || !size || size > hunkSize ||
                hunkOffset < headerSize || hunkOffset > stream.size - size) throw new Error('Invalid CHD hunk extent');
            dataOffset += size;
        } else {
            switch (type) {
                case HunkType.Self: lastSelf = bits.read(selfBits); break;
                case HunkType.NextSelf: lastSelf++; break;
                case HunkType.RepeatSelf: break;
                default: throw new Error('Invalid or parent-dependent CHD hunk');
            }
            if (lastSelf >= hunkCount) throw new Error('Invalid CHD hunk reference');
            hunkOffset = lastSelf;
            storedType = HunkType.Self;
        }
        map.setUint32(entry, (storedType << 24) | size);
        map.setUint16(entry + 4, Math.floor(hunkOffset / 0x100000000));
        map.setUint32(entry + 6, hunkOffset);
        map.setUint16(entry + 10, crc);
    }
    if (crc16(new Uint8Array(map.buffer)) !== header.getUint16(10)) throw new Error('Invalid CHD map checksum');
    return map;
}

export class Chd extends BaseAsyncStream {
    private readonly decoders = new ChdCodecs();
    private readonly decoded = new Map<number, Uint8Array>();
    private window = {start: 0, data: new Uint8Array(0)};

    private constructor(private readonly stream: AsyncStream, readonly size: number, private readonly hunkSize: number,
                        private readonly codecs: string[], private readonly map: DataView) { super(); }

    get name() { return this.stream.name; }
    get date() { return this.stream.date; }

    static async fromStreamAsync(source: AsyncStream) {
        // CHD keeps its own read-ahead window over the compressed data.
        const stream = source instanceof BufferedAsyncStream ? source.stream : source;
        const data = await readExact(stream, 0, headerSize);
        const header = new DataView(data);
        const text = new TextDecoder();
        if (text.decode(new Uint8Array(data, 0, 8)) !== CHD_MAGIC) throw new Error('Not a CHD file');
        if (header.getUint32(8) !== headerSize || header.getUint32(12) !== 5) throw new Error('Only CHD version 5 is supported');
        if (new Uint8Array(data, 104, 20).some(byte => byte !== 0)) throw new Error('This CHD requires a parent image');
        const size = Number(header.getBigUint64(32));
        const mapOffset = Number(header.getBigUint64(40));
        const hunkSize = header.getUint32(56);
        const unit = header.getUint32(60);
        const hunkCount = Math.ceil(size / hunkSize);
        if (unit !== sectorSize) throw new Error('Expected a PSP CHD with 2048-byte sectors');
        if (!size || size % sectorSize || !hunkSize || hunkSize % unit || hunkSize > 1024 * 1024 ||
            hunkCount > maxHunkCount || mapOffset < headerSize) throw new Error('Invalid CHD image dimensions');
        const codecs = Array.from({length: 4}, (_, index) => {
            const offset = 16 + index * 4;
            return header.getUint32(offset) ? text.decode(new Uint8Array(data, offset, 4)) : '';
        });
        for (const codec of codecs) if (codec && !chdCodecs.includes(codec)) throw new Error(`Unsupported CHD codec ${codec}`);
        const map = codecs[0] ? await readCompressedMap(stream, mapOffset, hunkCount, hunkSize, codecs)
            : new DataView(await readExact(stream, mapOffset, hunkCount * 4));
        return new Chd(stream, size, hunkSize, codecs, map);
    }

    private resolveHunk(hunk: number) {
        for (let depth = 0; depth < 64; depth++) {
            const entry = hunk * mapEntrySize;
            if (this.map.getUint8(entry) !== HunkType.Self) return hunk;
            hunk = uint48(this.map, entry + 4);
        }
        throw new Error('Circular CHD hunk reference');
    }

    private async decodeHunk(hunk: number) {
        const compressed = !!this.codecs[0];
        if (compressed) hunk = this.resolveHunk(hunk);
        const cached = this.decoded.get(hunk);
        if (cached) return cached;
        const entry = hunk * mapEntrySize;
        const type = compressed ? this.map.getUint8(entry) : HunkType.Stored;
        const offset = compressed ? uint48(this.map, entry + 4) : this.map.getUint32(hunk * 4) * this.hunkSize;
        const length = compressed ? this.map.getUint32(entry) & 0xffffff : this.hunkSize;
        if (!offset) return new Uint8Array(this.hunkSize);

        let window = this.window;
        if (offset < window.start || offset + length > window.start + window.data.length) {
            const readLength = Math.min(this.stream.size - offset, Math.max(length, cacheSize));
            if (readLength < length) throw new Error('CHD hunk outside the file');
            window = {start: offset, data: new Uint8Array(await readExact(this.stream, offset, readLength))};
            this.window = window;
        }
        const input = window.data.subarray(offset - window.start, offset - window.start + length);
        const data = type === HunkType.Stored ? input.slice() : await this.decoders.decode(this.codecs[type], input, this.hunkSize);
        if (data.length !== this.hunkSize || (compressed && crc16(data) !== this.map.getUint16(entry + 10))) {
            throw new Error(`Invalid CHD hunk ${hunk} checksum or size`);
        }
        if (this.decoded.size >= Math.max(1, Math.floor(cacheSize / this.hunkSize))) this.decoded.delete(this.decoded.keys().next().value!);
        this.decoded.set(hunk, data);
        return data;
    }

    async readChunkPromiseAsync(offset: number, count: number) {
        if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(count) || count < 0) {
            throw new Error('Invalid CHD read range');
        }
        const output = new Uint8Array(Math.max(0, Math.min(count, this.size - offset)));
        for (let cursor = 0; cursor < output.length;) {
            const position = offset + cursor;
            const data = await this.decodeHunk(Math.floor(position / this.hunkSize));
            const start = position % this.hunkSize;
            const length = Math.min(data.length - start, output.length - cursor);
            output.set(data.subarray(start, start + length), cursor);
            cursor += length;
        }
        return output.buffer;
    }
}
