import {EmulatorContext} from '../../emu/context';
import {I32, nativeFunction, U32, VOID} from '../utils';

type Encoding = 'utf8' | 'utf16' | 'sjis';

export class sceCcc {
    private readonly utf8Decoder = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true});
    private readonly utf16Decoder = new TextDecoder('utf-16le', {fatal: true, ignoreBOM: true});
    private readonly utf8Encoder = new TextEncoder();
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
            if (!tableAddress || !memory.isValidAddress(tableAddress) || memory.availableAfterAddress(tableAddress) < 0x20000) return 0;
            table = memory.getPointerDataView(tableAddress, 0x20000);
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
            const first = source[offset];
            if (encoding === 'sjis') {
                offset++;
                if (first < 0x80 || (first >= 0xa1 && first <= 0xdf)) {
                    yield first;
                    continue;
                }
                if (!((first >= 0x81 && first <= 0x9f) || (first >= 0xe0 && first <= 0xef))) return;
                const second = source[offset++];
                if (second === undefined || second < 0x40 || second === 0x7f || second > 0xfc) return;
                const row = 0x21 + 2 * (first - (first <= 0x9f ? 0x81 : 0xc1)) + (second >= 0x9f ? 1 : 0);
                const cell = second - (second >= 0x9f ? 0x7e : second >= 0x80 ? 0x20 : 0x1f);
                yield (row << 8) | cell;
                continue;
            }
            const high = source[offset + 1];
            const length = encoding === 'utf16' ? (high >= 0xd8 && high <= 0xdb ? 4 : 2) :
                first < 0x80 ? 1 : first < 0xe0 ? 2 : first < 0xf0 ? 3 : 4;
            if (offset + length > source.length) return;
            const decoder = encoding === 'utf16' ? this.utf16Decoder : this.utf8Decoder;
            let code: number;
            try {
                code = decoder.decode(source.subarray(offset, offset + length)).codePointAt(0)!;
            } catch {
                return;
            }
            yield code;
            offset += length;
        }
    }

    private encode(code: number, encoding: Encoding) {
        if (encoding === 'sjis') {
            if (code < 0x100) return [code];
            const row = (code >> 8) - 0x21;
            const cell = code & 0xff;
            if (row < 0 || row >= 94 || cell < 0x21 || cell > 0x7e) return undefined;
            const lead = (row >> 1) + (row < 62 ? 0x81 : 0xc1);
            const trail = cell + ((row & 1) ? 0x7e : cell < 0x60 ? 0x1f : 0x20);
            return [lead, trail];
        }
        if (encoding === 'utf8') return this.utf8Encoder.encode(String.fromCodePoint(code));
        if (code < 0x10000) return [code & 0xff, code >> 8];
        const pair = code - 0x10000;
        return [(pair >> 10) & 0xff, 0xd8 + (pair >> 18), pair & 0xff, 0xdc + ((pair >> 8) & 3)];
    }
}
