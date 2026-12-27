import {EmulatorContext} from "../../emu/context";
import {Stream} from "../../global/stream";
import {I32, nativeFunction, PTR, STRING, U32} from "../utils";

const headerNotFound = 0x80432025;

function lineEnd(bytes: Uint8Array, start: number) {
    let end = start;
    while (end < bytes.length && bytes[end] !== 0 && bytes[end] !== 10 && bytes[end] !== 13) end++;
    return end;
}

function isHorizontalSpace(byte: number) {
    return byte === 32 || byte === 9;
}

export class sceParseHttp {
	constructor(private context: EmulatorContext) { }

    @nativeFunction(0xAD7BFDEF, 150)
    @I32 sceParseHttpResponseHeader(@U32 header: number, @I32 length: number, @STRING field: string | null,
        @PTR value: Stream | null, @PTR valueLength: Stream | null) {
        const memory = this.context.memory;
        if (!memory.isValidRange(header, length) || !field || !value || value.available < 4 ||
            !valueLength || valueLength.available < 4) return -1;

        const name = field.trim().toLowerCase();
        const bytes = memory.getPointerU8Array(header, length);
        let line = 0;
        while (line < length) {
            const end = lineEnd(bytes, line);
            if (end === line) break;
            let colon = line;
            while (colon < end && bytes[colon] !== 58) colon++;
            if (colon < end) {
                let first = line;
                let last = colon;
                while (first < last && isHorizontalSpace(bytes[first])) first++;
                while (last > first && isHorizontalSpace(bytes[last - 1])) last--;
                const key = name.length !== 0 && last - first === name.length
                    ? memory.getPointerStream(header + first, name.length)!.readString(name.length).toLowerCase()
                    : null;
                if (key === name) {
                    let start = colon + 1;
                    while (start < end && isHorizontalSpace(bytes[start])) start++;
                    value.writeUInt32(header + start);
                    valueLength.writeUInt32(end - start);
                    return end - start;
                }
            }
            if (bytes[end] === 0) break;
            line = end + (bytes[end] === 13 && bytes[end + 1] === 10 ? 2 : 1);
        }

        value.writeUInt32(0);
        valueLength.writeUInt32(0);
        return headerNotFound;
    }

    @nativeFunction(0x8077A433, 150)
    @I32 sceParseHttpStatusLine(@U32 header: number, @I32 length: number, @PTR major: Stream | null,
        @PTR minor: Stream | null, @PTR code: Stream | null, @PTR comment: Stream | null,
        @PTR commentLength: Stream | null) {
        const memory = this.context.memory;
        if (!memory.isValidRange(header, length)) return -1;
        const end = lineEnd(memory.getPointerU8Array(header, length), 0);
        if (end > 1024 * 1024) return -1;
        const line = memory.getPointerStream(header, end)!.readString(end);
        const match = /^HTTP\/(\d)\.(\d)[\t ]+(\d{3})(.*)$/.exec(line);
        if (!match) return -1;

        const values = [+match[1], +match[2], +match[3], header + end - match[4].length, match[4].length];
        [major, minor, code, comment, commentLength].forEach((pointer, index) => {
            if (pointer && pointer.available >= 4) pointer.writeUInt32(values[index]);
        });
        return 0;
    }
}
