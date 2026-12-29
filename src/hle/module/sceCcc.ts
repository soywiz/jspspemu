import {EmulatorContext} from '../../emu/context';
import {I32, nativeFunction, U32, VOID} from '../utils';

type Encoding = 'utf8' | 'utf16' | 'sjis';

const utf8Decoder = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true});
const utf16Decoder = new TextDecoder('utf-16le', {fatal: true, ignoreBOM: true});
const utf8Encoder = new TextEncoder();
const tableBytes = 0x20000;

interface DecodedCharacter {
    code?: number;
    length: number;
}

function isUnicodeScalar(code: number) {
    return code <= 0x10ffff && (code < 0xd800 || code > 0xdfff);
}

function isSingleByteJis(code: number) {
    return code < 0x80 || (code >= 0xa1 && code <= 0xdf);
}

function isJisRowOrCell(code: number) {
    return code >= 0x21 && code <= 0x7e;
}

export class sceCcc {
    private readonly errorCharacter: Record<Encoding, number> = {utf8: 0, utf16: 0, sjis: 0};
    private jisToUcs = 0;
    private ucsToJis = 0;

    constructor(private context: EmulatorContext) { }

    @nativeFunction(0xB4D1CBBF, 150)
    @VOID sceCccSetTable(@U32 jisToUcs: number, @U32 ucsToJis: number) {
        this.jisToUcs = jisToUcs;
        this.ucsToJis = ucsToJis;
    }

    @nativeFunction(0x00D1378F, 150)
    @I32 sceCccUTF8toUTF16(@U32 dst: number, @U32 size: number, @U32 src: number) {
        return this.convert(dst, size, src, 'utf8', 'utf16');
    }

    @nativeFunction(0x6F82EE03, 150)
    @I32 sceCccUTF8toSJIS(@U32 dst: number, @U32 size: number, @U32 src: number) {
        return this.convert(dst, size, src, 'utf8', 'sjis');
    }

    @nativeFunction(0x41B724A5, 150)
    @I32 sceCccUTF16toUTF8(@U32 dst: number, @U32 size: number, @U32 src: number) {
        return this.convert(dst, size, src, 'utf16', 'utf8');
    }

    @nativeFunction(0xF1B73D12, 150)
    @I32 sceCccUTF16toSJIS(@U32 dst: number, @U32 size: number, @U32 src: number) {
        return this.convert(dst, size, src, 'utf16', 'sjis');
    }

    @nativeFunction(0xA62E6E80, 150)
    @I32 sceCccSJIStoUTF8(@U32 dst: number, @U32 size: number, @U32 src: number) {
        return this.convert(dst, size, src, 'sjis', 'utf8');
    }

    @nativeFunction(0xBEB47224, 150)
    @I32 sceCccSJIStoUTF16(@U32 dst: number, @U32 size: number, @U32 src: number) {
        return this.convert(dst, size, src, 'sjis', 'utf16');
    }

    @nativeFunction(0x17E1D813, 150)
    @U32 sceCccSetErrorCharUTF8(@U32 value: number) { return this.setErrorCharacter('utf8', value); }

    @nativeFunction(0xB8476CF4, 150)
    @U32 sceCccSetErrorCharUTF16(@U32 value: number) { return this.setErrorCharacter('utf16', value); }

    @nativeFunction(0xC56949AD, 150)
    @U32 sceCccSetErrorCharSJIS(@U32 value: number) { return this.setErrorCharacter('sjis', value); }

    @nativeFunction(0xB7D3C112, 150)
    @I32 sceCccStrlenUTF8(@U32 address: number) { return this.stringLength(address, 'utf8'); }

    @nativeFunction(0x4BDEB2A8, 150)
    @I32 sceCccStrlenUTF16(@U32 address: number) { return this.stringLength(address, 'utf16'); }

    @nativeFunction(0xD9392CCB, 150)
    @I32 sceCccStrlenSJIS(@U32 address: number) { return this.stringLength(address, 'sjis'); }

    @nativeFunction(0x92C05851, 150)
    @U32 sceCccEncodeUTF8(@U32 cursor: number, @U32 code: number) { return this.encodeNext(cursor, code, 'utf8'); }

    @nativeFunction(0x8406F469, 150)
    @VOID sceCccEncodeUTF16(@U32 cursor: number, @U32 code: number) { this.encodeNext(cursor, code, 'utf16'); }

    @nativeFunction(0x068C4320, 150)
    @U32 sceCccEncodeSJIS(@U32 cursor: number, @U32 code: number) { return this.encodeNext(cursor, code, 'sjis'); }

    @nativeFunction(0xC6A8BEE2, 150)
    @U32 sceCccDecodeUTF8(@U32 cursor: number) { return this.decodeNext(cursor, 'utf8'); }

    @nativeFunction(0xE0CF8091, 150)
    @U32 sceCccDecodeUTF16(@U32 cursor: number) { return this.decodeNext(cursor, 'utf16'); }

    @nativeFunction(0x953E6C10, 150)
    @U32 sceCccDecodeSJIS(@U32 cursor: number) { return this.decodeNext(cursor, 'sjis'); }

    @nativeFunction(0x90521AC5, 150)
    @I32 sceCccIsValidUTF8(@U32 code: number) { return Number(this.isPackedCharacter(code, 'utf8')); }

    @nativeFunction(0xCC0A8BDA, 150)
    @I32 sceCccIsValidUTF16(@U32 code: number) {
        if (code <= 0xffff) return Number(isUnicodeScalar(code));
        const head = code >>> 16, tail = code & 0xffff;
        return Number(head >= 0xd800 && head <= 0xdbff && tail >= 0xdc00 && tail <= 0xdfff);
    }

    @nativeFunction(0x67BF0D19, 150)
    @I32 sceCccIsValidSJIS(@U32 code: number) {
        return Number(code <= 0xffff && this.isPackedCharacter(code, 'sjis'));
    }

    @nativeFunction(0x76E33E9C, 150)
    @I32 sceCccIsValidUCS2(@U32 code: number) { return Number(code <= 0xffff && isUnicodeScalar(code)); }

    @nativeFunction(0xD2B18485, 150)
    @I32 sceCccIsValidUCS4(@U32 code: number) { return Number(isUnicodeScalar(code)); }

    @nativeFunction(0xBD11EEF3, 150)
    @I32 sceCccIsValidUnicode(@U32 code: number) { return Number(isUnicodeScalar(code)); }

    @nativeFunction(0xA2D5D209, 150)
    @I32 sceCccIsValidJIS(@U32 code: number) {
        if (code < 0x100) return Number(isSingleByteJis(code));
        return Number(isJisRowOrCell(code >>> 8) && isJisRowOrCell(code & 0xff));
    }

    private isPackedCharacter(code: number, encoding: 'utf8' | 'sjis') {
        // A packed character starts at the most significant occupied byte.
        const bytes = Uint8Array.of(code >>> 24, code >>> 16, code >>> 8, code);
        const start = Math.min(3, Math.clz32(code) >>> 3);
        const {code: decoded, length} = this.decode(bytes, start, encoding);
        return decoded !== undefined && length === bytes.length - start;
    }

    @nativeFunction(0x70ECAA10, 150)
    @U32 sceCccUCStoJIS(@U32 code: number, @U32 replacement: number) {
        return this.mapCharacter(this.ucsToJis, code, replacement & 0xFFFF);
    }

    @nativeFunction(0xFB7846E2, 150)
    @U32 sceCccJIStoUCS(@U32 code: number, @U32 replacement: number) {
        return this.mapCharacter(this.jisToUcs, code & 0xFFFF, replacement);
    }

    private mapCharacter(table: number, code: number, replacement: number) {
        const memory = this.context.memory;
        if (code > 0xFFFF || !memory.isValidRange(table, tableBytes)) return replacement;
        return memory.getPointerDataView(table + code * 2, 2).getUint16(0, true) || replacement;
    }

    private stringLength(address: number, encoding: Encoding) {
        const memory = this.context.memory;
        if (!memory.isValidRange(address, 1)) return 0;
        let count = 0;
        for (const character of this.characters(memory.getPointerU8Array(address), encoding)) {
            if (character === 0) break;
            count++;
        }
        return count;
    }

    private encodeNext(cursor: number, code: number, encoding: Encoding) {
        const memory = this.context.memory;
        if (!memory.isValidRange(cursor, 4)) return 0;
        const address = memory.lwu(cursor);
        if (encoding !== 'sjis' && !isUnicodeScalar(code)) {
            code = this.errorCharacter[encoding];
            if (code >= 0xD800 && code <= 0xDFFF) return 0;
        }
        const bytes = this.encode(code, encoding) ?? this.encode(this.errorCharacter[encoding], encoding);
        if (!bytes || !memory.isValidRange(address, bytes.length)) return 0;
        bytes.forEach((value, index) => memory.sb(address + index, value));
        const end = address + bytes.length;
        memory.sw(cursor, end);
        return end;
    }

    private decodeNext(cursor: number, encoding: Encoding) {
        const memory = this.context.memory;
        if (!memory.isValidRange(cursor, 4)) return 0;
        const address = memory.lwu(cursor);
        let available = 4;
        while (available && !memory.isValidRange(address, available)) available--;
        if (available < (encoding === 'utf16' ? 2 : 1)) return 0;
        const {code, length} = this.decode(memory.getPointerU8Array(address, available), 0, encoding);
        memory.sw(cursor, address + length);
        return code ?? this.errorCharacter[encoding];
    }

    private setErrorCharacter(encoding: Encoding, value: number) {
        const previous = this.errorCharacter[encoding];
        this.errorCharacter[encoding] = value & 0xffff;
        return previous;
    }

    private convert(dst: number, size: number, src: number, from: Encoding, to: Encoding) {
        const memory = this.context.memory;
        if (!dst || !src || !memory.isValidAddress(dst) || !memory.isValidAddress(src)) return 0;
        const tableAddress = from === 'sjis' ? this.jisToUcs : to === 'sjis' ? this.ucsToJis : 0;
        let table: DataView | undefined;
        if (from === 'sjis' || to === 'sjis') {
            if (!tableAddress || !memory.isValidAddress(tableAddress) || memory.availableAfterAddress(tableAddress) < tableBytes) return 0;
            table = memory.getPointerDataView(tableAddress, tableBytes);
        }

        const source = memory.getPointerU8Array(src);
        let end = -1;
        if (from === 'utf16') {
            for (let offset = 0; offset + 1 < source.length; offset += 2) {
                if (source[offset] === 0 && source[offset + 1] === 0) {
                    end = offset;
                    break;
                }
            }
        } else {
            end = source.indexOf(0);
        }
        const terminatorSize = to === 'utf16' ? 2 : 1;
        const capacity = Math.min(size, memory.availableAfterAddress(dst));
        if (end < 0 || capacity < terminatorSize) return 0;

        const output = memory.getPointerU8Array(dst, capacity);
        let written = 0;
        let count = 0;
        for (const character of this.characters(source.subarray(0, end), from)) {
            let code = character;
            if (from === 'sjis') code = table!.getUint16(character * 2, true) || this.errorCharacter[to];
            if (to === 'sjis') code = (character < 0x10000 ? table!.getUint16(character * 2, true) : 0) || this.errorCharacter.sjis;
            const bytes = this.encode(code, to);
            if (!bytes || written + bytes.length + terminatorSize > capacity) break;
            output.set(bytes, written);
            written += bytes.length;
            count++;
        }
        output.fill(0, written, written + terminatorSize);
        return count;
    }

    private *characters(source: Uint8Array, encoding: Encoding) {
        for (let offset = 0; offset < source.length;) {
            const {code, length} = this.decode(source, offset, encoding);
            if (code === undefined) return;
            yield code;
            offset += length;
        }
    }

    private decode(source: Uint8Array, offset: number, encoding: Encoding): DecodedCharacter {
        const first = source[offset];
        const second = source[offset + 1];
        if (encoding === 'sjis') {
            if (isSingleByteJis(first)) return {code: first, length: 1};
            if (!((first >= 0x81 && first <= 0x9f) || (first >= 0xe0 && first <= 0xef)) || !second) return {length: 1};
            if (second < 0x40 || second === 0x7f || second > 0xfc) return {length: 2};
            const row = 0x21 + 2 * (first - (first <= 0x9f ? 0x81 : 0xc1)) + (second >= 0x9f ? 1 : 0);
            const cell = second - (second >= 0x9f ? 0x7e : second >= 0x80 ? 0x20 : 0x1f);
            return {code: (row << 8) | cell, length: 2};
        }
        if (encoding === 'utf16') {
            const length = second >= 0xd8 && second <= 0xdb ? 4 : 2;
            if (offset + length > source.length) return {length: 2};
            try {
                return {code: utf16Decoder.decode(source.subarray(offset, offset + length)).codePointAt(0), length};
            } catch {
                return {length: 2};
            }
        }
        if (first < 0x80) return {code: first, length: 1};
        if (first < 0xc2 || first > 0xf4) return {length: 1};
        const length = first < 0xe0 ? 2 : first < 0xf0 ? 3 : 4;
        if (offset + length > source.length) return {length: 1};
        for (let index = 1; index < length; index++) {
            if ((source[offset + index] & 0xc0) !== 0x80) return {length: index};
        }
        try {
            return {code: utf8Decoder.decode(source.subarray(offset, offset + length)).codePointAt(0), length};
        } catch {
            return {length};
        }
    }

    private encode(code: number, encoding: Encoding) {
        if (encoding === 'sjis') {
            if (code < 0x100) return [code];
            const high = code >>> 8;
            const cell = code & 0xff;
            if (!isJisRowOrCell(high) || !isJisRowOrCell(cell)) return undefined;
            const row = high - 0x21;
            const lead = (row >> 1) + (row < 62 ? 0x81 : 0xc1);
            const trail = cell + ((row & 1) ? 0x7e : cell < 0x60 ? 0x1f : 0x20);
            return [lead, trail];
        }
        if (encoding === 'utf8') return utf8Encoder.encode(String.fromCodePoint(code));
        if (code < 0x10000) return [code & 0xff, code >> 8];
        const pair = code - 0x10000;
        return [(pair >> 10) & 0xff, 0xd8 + (pair >> 18), pair & 0xff, 0xdc + ((pair >> 8) & 3)];
    }
}
