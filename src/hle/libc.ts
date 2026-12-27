import {Memory} from "../core/memory";
import {Stream} from "../global/stream";

export function asciiLower(byte: number) {
    return byte >= 65 && byte <= 90 ? byte + 32 : byte;
}

export function asciiUpper(value: number) {
    return value >= 97 && value <= 122 ? value - 32 : value;
}

export function asciiType(value: number) {
    const byte = value & 0xFF;
    if (byte >= 65 && byte <= 90) return byte <= 70 ? 0x41 : 0x01;
    if (byte >= 97 && byte <= 122) return byte <= 102 ? 0x42 : 0x02;
    if (byte >= 48 && byte <= 57) return 0x04;
    if (byte >= 9 && byte <= 13) return 0x08;
    if (byte < 32 || byte === 127) return 0x20;
    if (byte === 32) return 0x18;
    return byte < 127 ? 0x10 : 0;
}

export function compareBytes(first: Stream | null, second: Stream | null, count: number, string: boolean, ignoreCase = false) {
    if (count === 0) return 0;
    if (!first || !second) return Number(first !== null) - Number(second !== null);
    const length = Math.min(count, first.available, second.available);
    for (let index = 0; index < length; index++) {
        const a = first.readUInt8();
        const b = second.readUInt8();
        const difference = ignoreCase ? asciiLower(a) - asciiLower(b) : a - b;
        if (difference || (string && !a)) return difference;
    }
    return 0;
}

export function parseInteger(text: string, base: number, signed = false) {
    if (base !== 0 && (base < 2 || base > 36)) return {value: 0, end: 0};
    const leading = /^[\t\n\v\f\r ]*[+-]?/.exec(text)![0];
    let position = leading.length;
    const sign = leading.endsWith("-") ? -1 : 1;
    if ((base === 0 || base === 16) && /^0x[0-9a-f]/i.test(text.slice(position))) {
        position += 2;
        base = 16;
    }
    if (base === 0) base = text[position] === "0" ? 8 : 10;
    const firstDigit = position;
    let value = 0;
    for (; position < text.length; position++) {
        const byte = asciiLower(text.charCodeAt(position));
        const digit = byte >= 97 && byte <= 122 ? byte - 87 : byte >= 48 && byte <= 57 ? byte - 48 : 36;
        if (digit >= base) break;
        value = Math.min(0x100000000, value * base + digit);
    }
    const maximum = signed ? (sign < 0 ? 0x80000000 : 0x7FFFFFFF) : 0xFFFFFFFF;
    const result = Math.min(value, maximum) * (signed || value <= maximum ? sign : 1);
    return {value: signed ? result : result >>> 0, end: position === firstDigit ? 0 : position};
}

export function findByte(memory: Memory, address: number, value: number, last: boolean) {
    if (!memory.isValidRange(address, 1)) return 0;
    const input = memory.getPointerStream(address)!;
    let found = 0;
    while (input.available) {
        const offset = input.position;
        const byte = input.readUInt8();
        if (byte === (value & 0xFF)) {
            found = address + offset;
            if (!last) break;
        }
        if (!byte) break;
    }
    return found;
}

export function writeCString(memory: Memory, destination: number, source: Stream | null, offset: number, count?: number) {
    const text = source?.readStringz(count) ?? "";
    const size = count ?? (text.length + 1);
    if (!size) return destination;
    if (!source || source === Stream.INVALID || !memory.isValidRange(destination + offset, size)) return 0;
    const output = memory.getPointerStream(destination + offset, size)!;
    output.writeString(text);
    if (output.available) memory.memset(destination + offset + text.length, 0, output.available);
    return destination;
}
