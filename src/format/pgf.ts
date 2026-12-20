import {Stream} from "../global/stream";
import {registerStateTypes} from "../global/state_callback";

const pgfHeaderSize = 392;
const revision3ExtraSize = 20;

export type PgfReadOperation = {seek: number} | {size: number; count: number; optional?: boolean};

function packedTableSize(count: number, width: number) {
    if (count < 0 || width < 0 || width > 32 || (count > 0 && width === 0)) throw new Error('Invalid PGF table');
    return Math.ceil(count * width / 32) * 4;
}

export function* readPgfMetadata(): Generator<PgfReadOperation, Uint8Array, Uint8Array> {
    yield {seek: 0};
    const start = yield {size: 12, count: 1};
    const header = new Uint8Array(pgfHeaderSize);
    header.set(start);
    header.set(yield {size: pgfHeaderSize - start.length, count: 1}, start.length);
    const view = new DataView(header.buffer);
    const revision = view.getUint32(8, true);
    if (view.getUint32(4, true) !== 0x30464750 || (revision !== 2 && revision !== 3)) throw new Error('Invalid PGF header');

    yield {seek: pgfHeaderSize};
    const parts: Uint8Array[] = [header];
    const extension = revision === 3 ? yield {size: revision3ExtraSize, count: 1} : new Uint8Array(0);
    parts.push(extension);
    let offset = header.length + extension.length;
    yield {seek: offset};
    for (let table = 0; table < 4; table++) {
        const count = view.getUint8(258 + table);
        if (count) parts.push(yield {size: 8, count});
        offset += count * 8;
    }

    const shadowSize = packedTableSize(view.getInt32(364, true), view.getInt32(368, true));
    const charMapSize = packedTableSize(view.getInt32(16, true), view.getInt32(24, true));
    const pointerSize = packedTableSize(view.getInt32(20, true), view.getInt32(28, true));
    const ranges = extension.length ? new DataView(extension.buffer, extension.byteOffset, extension.byteLength) : null;
    const rangeSize = ranges ? 4 * (ranges.getUint16(4, true) + ranges.getUint16(12, true)) : 0;
    yield {seek: offset};
    for (const size of [shadowSize, rangeSize, charMapSize, pointerSize]) {
        if (size) parts.push(yield {size, count: 1});
        offset += size;
    }
    const metadata = new Uint8Array(offset);
    offset = 0;
    for (const part of parts) {
        metadata.set(part, offset);
        offset += part.length;
    }
    return metadata;
}

interface PackedTable {
    offset: number;
    count: number;
    width: number;
}

type MetricPair = [number, number];

export interface PgfGlyph {
    width: number;
    height: number;
    left: number;
    top: number;
    shadowFlags: number;
    shadowId: number;
    metrics: MetricPair[];
    flags: number;
    bitmapData: Uint8Array;
    bitmapPosition: number;
    record: Uint8Array;
}

export class PgfFont {
    get name() {
        return String.fromCharCode(...this.data.subarray(53, 117)).split('\0', 1)[0];
    }

    readonly firstCharacter: number;
    readonly horizontalSize: number;
    readonly verticalSize: number;
    readonly horizontalDpi: number;
    readonly verticalDpi: number;
    private readonly characterMap: PackedTable;
    private readonly characterPointers: PackedTable;
    private readonly shadowMap: PackedTable;
    private readonly ranges: Array<{first: number, count: number}> = [];
    private readonly metricTables: MetricPair[][] = [];
    private readonly glyphOffset: number;
    private readonly view: DataView;
    private readonly glyphData = new Map<number, Uint8Array>();
    private glyphPositions?: number[];

    constructor(private readonly data: Uint8Array) {
        this.view = new DataView(data.buffer, data.byteOffset, data.byteLength);
        const view = this.view;
        if (data.length < pgfHeaderSize || view.getUint32(4, true) !== 0x30464750) throw new Error('Invalid PGF header');
        const revision = view.getUint32(8, true);
        if (revision !== 2 && revision !== 3) throw new Error('Unsupported PGF revision');
        this.horizontalSize = view.getInt32(36, true) / 64;
        this.verticalSize = view.getInt32(40, true) / 64;
        this.horizontalDpi = view.getInt32(44, true) / 64;
        this.verticalDpi = view.getInt32(48, true) / 64;
        this.firstCharacter = view.getUint16(182, true);

        let offset = pgfHeaderSize + (revision === 3 ? revision3ExtraSize : 0);
        if (offset > data.length) throw new Error('Incomplete PGF header');
        for (let table = 0; table < 4; table++) {
            const count = view.getUint8(258 + table);
            if (offset + count * 8 > data.length) throw new Error('Incomplete PGF metric table');
            const entries: MetricPair[] = [];
            for (let index = 0; index < count; index++, offset += 8) {
                entries.push([view.getInt32(offset, true), view.getInt32(offset + 4, true)]);
            }
            this.metricTables.push(entries);
        }
        const readTable = (count: number, width: number) => {
            const table = {offset, count, width};
            offset += packedTableSize(count, width);
            if (offset > data.length) throw new Error('Incomplete PGF table');
            return table;
        };
        this.shadowMap = readTable(view.getInt32(364, true), view.getInt32(368, true));

        if (revision === 3) {
            const count = view.getUint16(pgfHeaderSize + 4, true);
            const secondCount = view.getUint16(pgfHeaderSize + 12, true);
            if (offset + (count + secondCount) * 4 > data.length) throw new Error('Incomplete PGF character ranges');
            for (let index = 0; index < count; index++, offset += 4) {
                this.ranges.push({first: view.getUint16(offset, true), count: view.getUint16(offset + 2, true)});
            }
            offset += secondCount * 4;
        }
        this.characterMap = readTable(view.getInt32(16, true), view.getInt32(24, true));
        this.characterPointers = readTable(view.getInt32(20, true), view.getInt32(28, true));
        if (!this.ranges.length) this.ranges.push({first: this.firstCharacter, count: this.characterMap.count});
        this.glyphOffset = offset * 8;
    }

    private readBits(position: number, count: number, data = this.data) {
        if (position + count > data.length * 8) throw new Error('Incomplete PGF glyph');
        let result = 0;
        for (let shift = 0; shift < count;) {
            const bit = position & 7;
            const bits = Math.min(8 - bit, count - shift);
            result |= ((data[position >>> 3] >>> bit) & ((1 << bits) - 1)) << shift;
            shift += bits;
            position += bits;
        }
        return result >>> 0;
    }

    private glyphIndex(character: number) {
        let index = 0;
        for (const range of this.ranges) {
            const offset = character - range.first;
            if (offset >= 0 && offset < range.count) {
                const entry = index + offset;
                if (entry >= this.characterMap.count) return -1;
                return this.readBits(this.characterMap.offset * 8 + entry * this.characterMap.width, this.characterMap.width);
            }
            index += range.count;
        }
        return -1;
    }

    private glyphPosition(character: number) {
        const index = this.glyphIndex(character);
        if (index < 0 || index >= this.characterPointers.count) return -1;
        return this.glyphPositionAt(index);
    }

    private glyphPositionAt(index: number) {
        const table = this.characterPointers;
        return this.glyphOffset + this.readBits(table.offset * 8 + index * table.width, table.width) * 32;
    }

    private *loadGlyph(character: number): Generator<PgfReadOperation, void, Uint8Array> {
        const position = this.glyphPosition(character);
        if (position < this.data.length * 8 || this.glyphData.has(position)) return;
        this.glyphPositions ??= Array.from(new Set(Array.from({length: this.characterPointers.count}, (_, index) =>
            this.glyphPositionAt(index)))).sort((left, right) => left - right);
        const end = this.glyphPositions[this.glyphPositions.indexOf(position) + 1];
        yield {seek: position / 8};
        if (end !== undefined) {
            this.glyphData.set(position, yield {size: (end - position) / 8, count: 1});
            return;
        }

        // The last entry has no following pointer. Its two records carry their own lengths.
        const header = yield {size: 2, count: 1};
        const size = this.readBits(0, 14, header);
        if (size < 6) throw new Error('Invalid PGF glyph length');
        const body = yield {size: size - 2, count: 1};
        const shadowHeader = yield {size: 2, count: 1, optional: true};
        const shadowSize = shadowHeader.length ? this.readBits(0, 14, shadowHeader) : 0;
        const shadow = shadowSize > 2 ? yield {size: shadowSize - 2, count: 1} : new Uint8Array(0);
        const bytes = new Uint8Array(header.length + body.length + shadowHeader.length + shadow.length);
        bytes.set(header);
        bytes.set(body, header.length);
        bytes.set(shadowHeader, size);
        bytes.set(shadow, size + shadowHeader.length);
        this.glyphData.set(position, bytes);
    }

    *loadGlyphForCharacter(character: number, alternate: number, shadow: boolean): Generator<PgfReadOperation, void, Uint8Array> {
        for (const code of [character, alternate]) {
            yield* this.loadGlyph(code);
            const glyph = this.readGlyph(code);
            if (!glyph) continue;
            if (!shadow) return;
            const target = this.shadowCharacter(glyph);
            if (target >= 0) yield* this.loadGlyph(target);
            if (this.readShadow(code)) return;
        }
    }

    readGlyph(character: number): PgfGlyph | null {
        const start = this.glyphPosition(character);
        if (start < 0) return null;
        const chunk = this.glyphData.get(start);
        const data = chunk ?? this.data;
        const base = chunk ? 0 : start;
        let position = base + 14;
        const read = (count: number) => {
            const result = this.readBits(position, count, data);
            position += count;
            return result;
        };
        try {
            const width = read(7), height = read(7);
            const left = read(7) << 25 >> 25, top = read(7) << 25 >> 25;
            const flags = read(6);
            const shadowFlags = (read(2) << 5) | (read(2) << 3) | read(3);
            const shadowId = read(9);
            const metrics = this.metricTables.map((table, tableIndex): MetricPair =>
                (flags & (4 << tableIndex)) ? table[read(8)] ?? [0, 0] : [read(32) | 0, read(32) | 0]);
            const recordSize = this.readBits(base, 14, data);
            const record = data.subarray(base / 8 + 8, base / 8 + recordSize);
            return {width, height, left, top, shadowFlags, shadowId, metrics, flags, bitmapData: data, bitmapPosition: position, record};
        } catch {
            return null;
        }
    }

    private shadowCharacter(glyph: PgfGlyph) {
        const table = this.shadowMap;
        return glyph.shadowId < table.count ? this.readBits(table.offset * 8 + glyph.shadowId * table.width, table.width) : -1;
    }

    readShadow(character: number): PgfGlyph | null {
        const glyph = this.readGlyph(character);
        if (!glyph) return null;
        const start = this.glyphPosition(this.shadowCharacter(glyph));
        if (start < 0) return null;
        try {
            const chunk = this.glyphData.get(start);
            const data = chunk ?? this.data;
            const base = chunk ? 0 : start;
            const recordStart = base + this.readBits(base, 14, data) * 8;
            const position = recordStart + 14;
            const width = this.readBits(position, 7, data);
            const height = this.readBits(position + 7, 7, data);
            const left = this.readBits(position + 14, 7, data) << 25 >> 25;
            const top = this.readBits(position + 21, 7, data) << 25 >> 25;
            const flags = this.readBits(position + 28, 6, data);
            const record = data.subarray(recordStart / 8 + 6, recordStart / 8 + this.readBits(recordStart, 14, data));
            return {...glyph, width, height, left, top, flags, bitmapData: data, bitmapPosition: position + 34, record};
        } catch {
            return null;
        }
    }

    decodeBitmap(glyph: PgfGlyph) {
        const {width, height, flags, bitmapData} = glyph;
        const direction = flags & 3;
        if ((direction !== 1 && direction !== 2) || width === 0 || height === 0) return null;
        const pixels = new Uint8Array(width * height);
        const end = bitmapData.length * 8;
        let position = glyph.bitmapPosition;
        let index = 0;
        const readNibble = () => {
            const value = this.readBits(position, 4, bitmapData);
            position += 4;
            return value;
        };
        while (index < pixels.length && position + 8 <= end) {
            const command = readNibble();
            if (command < 8) {
                const next = Math.min(index + command + 1, pixels.length);
                pixels.fill(readNibble(), index, next);
                index = next;
            } else {
                const next = Math.min(index + 16 - command, pixels.length, index + Math.floor((end - position) / 4));
                while (index < next) pixels[index++] = readNibble();
            }
        }
        if (direction === 1) return pixels;
        const rows = new Uint8Array(pixels.length);
        for (let y = 0; y < height; y++) {
            for (let x = 0; x < width; x++) rows[y * width + x] = pixels[x * height + y];
        }
        return rows;
    }

    writeFontInfo(destination: Stream) {
        const view = this.view;
        const metrics = [244, 248, 212, 216, 220, 224, 228, 232, 236, 240].map(offset => view.getInt32(offset, true));
        for (const metric of metrics) destination.writeInt32(metric);
        for (const metric of metrics) destination.writeFloat32(metric / 64);
        destination.writeUInt16(view.getUint16(252, true)).writeUInt16(view.getUint16(254, true));
        destination.writeUInt32(this.characterPointers.count).writeUInt32(0);
    }

    get bitsPerPixel() { return this.view.getUint8(34); }
    get metadataSize() { return this.glyphOffset / 8 - pgfHeaderSize; }
    get cacheAllocationSizes() {
        const tables = this.metricTables.map(table => table.length * 8);
        const packed = ({width, count}: PackedTable) => packedTableSize(count, width);
        const revision3 = this.view.getUint32(8, true) === 3;
        return [...tables, packed(this.shadowMap),
            revision3 ? 4 * this.view.getUint16(pgfHeaderSize + 4, true) : 0,
            revision3 ? 4 * this.view.getUint16(pgfHeaderSize + 12, true) : 0,
            packed(this.characterMap), packed(this.characterPointers)];
    }
}

registerStateTypes('pgf', {PgfFont});
