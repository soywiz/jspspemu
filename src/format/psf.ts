import "../emu/global"
import {
    Struct,
    StructArray,
    StructClass,
    StructUInt16,
    StructUInt32,
    StructUInt8,
    UInt16,
    UInt32,
    UInt8
} from "../global/struct";
import {MathUtils} from "../global/math";
import {StringDictionary} from "../global/utils";
import {Stream} from "../global/stream";

enum DataType {
	Binary = 0,
	Text = 2,
	Int = 4,
}

class HeaderStruct extends Struct {
	@StructUInt32 magic: number = 0
    @StructUInt32 version: number = 0
    @StructUInt32 keyTable: number = 0
    @StructUInt32 valueTable: number = 0
    @StructUInt32 numberOfPairs: number = 0
}

export interface IEntryStruct {
	key: string;
	value: any;
    textBytes?: Uint8Array;
    valueSizePad: number;
}

class EntryStruct extends Struct implements IEntryStruct {
	@StructUInt16 keyOffset: number = 0
    @StructUInt8 alignment: number = 4
    @StructUInt8 dataType: DataType = DataType.Binary
    @StructUInt32 valueSize: number = 0
    @StructUInt32 valueSizePad: number = 0
    @StructUInt32 valueOffset: number = 0

    key: string = ''
    value: any
    textBytes?: Uint8Array;
}

interface PsfField {
    value: string | number | Uint8Array;
    encodedText?: boolean;
    capacity?: number;
}

const utf8 = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true});

function decodeText(bytes: Uint8Array) {
    const zero = bytes.indexOf(0);
    const text = zero < 0 ? bytes : bytes.subarray(0, zero);
    try { return utf8.decode(text); }
    catch {
        // Some guest titles use the modified UTF-8 encoding of NUL.
        // Treat it as a terminator only when the prefix is valid UTF-8.
        const terminator = text.findIndex((byte, index) => byte === 0xc0 && text[index + 1] === 0x80);
        if (terminator >= 0) {
            try { return utf8.decode(text.subarray(0, terminator)); }
            catch { /* Leave legacy encodings intact for the display fallback. */ }
        }
        // Some games use Shift JIS in individual savedata fields, even in
        // European releases. Never re-encode this display fallback on disk.
        try { return new TextDecoder('shift_jis', {fatal: true}).decode(text); }
        catch { return Stream.fromUint8Array(text).readStringz(); }
    }
}

export class Psf {
	public entries: IEntryStruct[] = [];
	public entriesByName: StringDictionary<any> = {};
	// @ts-ignore
    private header: HeaderStruct;

	constructor() {
	}

	static fromStream(stream: Stream) {
        const psf = new Psf();
        psf.load(stream);
		return psf;
	}

    static encode(fields: Record<string, PsfField>) {
        const encoder = new TextEncoder();
        let keyOffset = 0;
        let valueOffset = 0;
        const entries = Object.keys(fields).sort().map(key => {
            const {value, capacity, encodedText} = fields[key];
            const name = encoder.encode(key + '\0');
            const entry = new EntryStruct();
            let bytes: Uint8Array;
            if (typeof value === 'string') {
                entry.dataType = DataType.Text;
                bytes = encoder.encode(value + '\0');
            } else if (typeof value === 'number') {
                entry.dataType = DataType.Int;
                bytes = new Uint8Array(4);
                new DataView(bytes.buffer).setInt32(0, value, true);
            } else {
                if (encodedText) entry.dataType = DataType.Text;
                bytes = value;
            }
            entry.keyOffset = keyOffset;
            entry.valueOffset = valueOffset;
            entry.valueSize = bytes.length;
            entry.valueSizePad = MathUtils.nextAligned(Math.max(bytes.length, capacity ?? 0), 4);
            keyOffset += name.length;
            valueOffset += entry.valueSizePad;
            return {entry, name, bytes};
        });

        const header = new HeaderStruct();
        header.magic = 0x46535000;
        header.version = 0x00000101;
        header.numberOfPairs = entries.length;
        header.keyTable = HeaderStruct.struct.length + EntryStruct.struct.length * entries.length;
        header.valueTable = MathUtils.nextAligned(header.keyTable + keyOffset, 4);
        const output = Stream.fromSize(header.valueTable + valueOffset);
        HeaderStruct.struct.write(output, header);
        for (const {entry, name, bytes} of entries) {
            EntryStruct.struct.write(output, entry);
            output.sliceFrom(header.keyTable + entry.keyOffset).writeBytes(name);
            output.sliceFrom(header.valueTable + entry.valueOffset).writeBytes(bytes);
        }
        return output.toArrayBuffer();
    }

    encodeWith(replacements: Record<string, PsfField>) {
        const fields: Record<string, PsfField> = Object.create(null);
        for (const entry of this.entries) {
            fields[entry.key] = {value: entry.textBytes ?? (entry.value instanceof Stream ? entry.value.toUInt8Array() : entry.value),
                encodedText: !!entry.textBytes, capacity: entry.valueSizePad};
        }
        return Psf.encode(Object.assign(fields, replacements));
    }

	load(stream: Stream) {
        const header = this.header = HeaderStruct.struct.read(stream);
        if (header.magic != 0x46535000) throw ("Not a PSF file");
        const entries = StructArray<EntryStruct>(EntryStruct.struct, header.numberOfPairs).read(stream);
        const entriesByName: StringDictionary<IEntryStruct> = {};

        const keysStream = stream.sliceWithLength(header.keyTable);
        const valuesStream = stream.sliceWithLength(header.valueTable);

        entries.forEach(entry => {
            const key = keysStream.sliceWithLength(entry.keyOffset).readUtf8Stringz();
            const valueStream = valuesStream.sliceWithLength(entry.valueOffset, entry.valueSize);
            entry.key = key;

			switch (entry.dataType) {
				case DataType.Binary: entry.value = valueStream.sliceWithLength(0); break;
				case DataType.Int: entry.value = valueStream.readInt32(); break;
                case DataType.Text:
                    entry.textBytes = valueStream.readAllBytes();
                    entry.value = decodeText(entry.textBytes);
                    break;
				default: throw `Unknown dataType: ${entry.dataType}`;
			}

			entriesByName[entry.key] = entry.value;
		});

		this.entries = entries;
		this.entriesByName = entriesByName;
	}
}
