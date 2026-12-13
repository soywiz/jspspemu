import {Stream} from "../global/stream";

const pgfHeaderSize = 392;
const revision3ExtraSize = 20;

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
    bitmapPosition: number;
}

export class PgfFont {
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
            if (count < 0 || width < 0 || width > 32 || (count > 0 && width === 0)) throw new Error('Invalid PGF table');
            const table = {offset, count, width};
            offset += Math.ceil(count * width / 32) * 4;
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

    private readBits(position: number, count: number) {
        if (position + count > this.data.length * 8) throw new Error('Incomplete PGF glyph');
        let result = 0;
        for (let shift = 0; shift < count;) {
            const bit = position & 7;
            const bits = Math.min(8 - bit, count - shift);
            result |= ((this.data[position >>> 3] >>> bit) & ((1 << bits) - 1)) << shift;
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
        const pointer = this.readBits(this.characterPointers.offset * 8 + index * this.characterPointers.width, this.characterPointers.width);
        return this.glyphOffset + pointer * 32;
    }

    readGlyph(character: number): PgfGlyph | null {
        const start = this.glyphPosition(character);
        if (start < 0) return null;
        let position = start + 14;
        const read = (count: number) => {
            const result = this.readBits(position, count);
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
            return {width, height, left, top, shadowFlags, shadowId, metrics, flags, bitmapPosition: position};
        } catch {
            return null;
        }
    }

    readShadow(character: number): PgfGlyph | null {
        const glyph = this.readGlyph(character);
        const table = this.shadowMap;
        if (!glyph || glyph.shadowId >= table.count) return null;
        const shadowCharacter = this.readBits(table.offset * 8 + glyph.shadowId * table.width, table.width);
        const start = this.glyphPosition(shadowCharacter);
        if (start < 0) return null;
        try {
            const position = start + this.readBits(start, 14) * 8 + 14;
            const width = this.readBits(position, 7);
            const height = this.readBits(position + 7, 7);
            const left = this.readBits(position + 14, 7) << 25 >> 25;
            const top = this.readBits(position + 21, 7) << 25 >> 25;
            const flags = this.readBits(position + 28, 6);
            return {...glyph, width, height, left, top, flags, bitmapPosition: position + 34};
        } catch {
            return null;
        }
    }

    decodeBitmap(glyph: PgfGlyph) {
        const {width, height, flags} = glyph;
        const direction = flags & 3;
        if ((direction !== 1 && direction !== 2) || width === 0 || height === 0) return null;
        const pixels = new Uint8Array(width * height);
        const end = this.data.length * 8;
        let position = glyph.bitmapPosition;
        let index = 0;
        const readNibble = () => {
            const value = this.readBits(position, 4);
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
}
