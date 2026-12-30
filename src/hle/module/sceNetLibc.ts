import {EmulatorContext} from "../../emu/context";
import {Stream} from "../../global/stream";
import {CPUSTATE, I32, nativeFunction, PTR, U32} from "../utils";
import {CpuState} from "../../core/cpu/cpu_core";
import {asciiLower, asciiType, asciiUpper, compareBytes, findByte, parseInteger, writeCString} from "../libc";
import {printfToBuffer} from "../printf";

function swap16(value: number) {
    return ((value & 0xFF) << 8) | ((value >>> 8) & 0xFF);
}

function swap32(value: number) {
    return (swap16(value) << 16) | swap16(value >>> 16);
}

export class sceNet {
    constructor(private context: EmulatorContext) {}

    @nativeFunction(0xCF705E46, 150)
    @I32 sceNetSprintf(@CPUSTATE state: CpuState, @PTR output: Stream | null, @PTR format: Stream | null) {
        return printfToBuffer(state, output, format, 2);
    }

    @nativeFunction(0x8687B5AB, 150)
    @I32 sceNetVsprintf(@CPUSTATE state: CpuState, @PTR output: Stream | null, @PTR format: Stream | null, @U32 args: number) {
        return printfToBuffer(state, output, format, 0, undefined, index => {
            const address = args + index * 4;
            return state.memory.isValidRange(address, 4) ? state.memory.lwu(address) : undefined;
        });
    }

    @nativeFunction(0x39C1BF02, 150)
    @U32 sceNetHtons(@U32 value: number) { return swap16(value); }

    @nativeFunction(0x4CE03207, 150)
    @U32 sceNetNtohs(@U32 value: number) { return swap16(value); }

    @nativeFunction(0xF5805EFE, 150)
    @U32 sceNetHtonl(@U32 value: number) { return swap32(value); }

    @nativeFunction(0x93C4AF7E, 150)
    @U32 sceNetNtohl(@U32 value: number) { return swap32(value); }

    @nativeFunction(0x1858883D, 150)
    @I32 sceNetRand() { return (Math.random() * 0x100000000) | 0; }

    @nativeFunction(0x750F705D, 150)
    @I32 sceNetLook_ctype_table(@I32 value: number) {
        return asciiType(value);
    }

    @nativeFunction(0x96EF9DA1, 150)
    @I32 sceNetTolower(@I32 value: number) { return asciiLower(value); }

    @nativeFunction(0xC13C9307, 150)
    @I32 sceNetToupper(@I32 value: number) { return asciiUpper(value); }

    @nativeFunction(0x1FB2FDDD, 150)
    @I32 sceNetAtoi(@PTR input: Stream | null) {
        return parseInteger(input?.readStringz() ?? "", 10, true).value;
    }

    @nativeFunction(0x2A73ADDC, 150)
    @U32 sceNetStrtoul(@U32 address: number, @PTR end: Stream | null, @I32 base: number) {
        const memory = this.context.memory;
        const text = memory.isValidRange(address, 1) ? memory.getPointerStream(address)!.readStringz() : "";
        const parsed = parseInteger(text, base);
        if (end && end.available >= 4) end.writeUInt32(address + parsed.end);
        return parsed.value;
    }

    @nativeFunction(0x4753D878, 150)
    @U32 sceNetMemmove(@U32 destination: number, @U32 source: number, @U32 size: number) {
        const memory = this.context.memory;
        if (size === 0) return destination;
        if (!memory.isValidRange(destination, size) || !memory.isValidRange(source, size)) return -1;
        memory.copy(source, destination, size);
        return destination;
    }

    @nativeFunction(0x2F305274, 150)
    @U32 sceNetBcopy(@U32 source: number, @U32 destination: number, @U32 size: number) {
        return this.sceNetMemmove(destination, source, size);
    }

    @nativeFunction(0xEF097716, 150)
    @U32 sceNetMemcpy(@U32 destination: number, @U32 source: number, @U32 size: number) {
        return this.sceNetMemmove(destination, source, size);
    }

    @nativeFunction(0xE0A81C7C, 150)
    @I32 sceNetMemcmp(@PTR a: Stream | null, @PTR b: Stream | null, @U32 size: number) {
        return compareBytes(a, b, size, false);
    }

    @nativeFunction(0xA0F16ABD, 150)
    @I32 sceNetStrcmp(@PTR a: Stream | null, @PTR b: Stream | null) { return compareBytes(a, b, Infinity, true); }

    @nativeFunction(0x94DCA9F0, 150)
    @I32 sceNetStrncmp(@PTR a: Stream | null, @PTR b: Stream | null, @U32 size: number) { return compareBytes(a, b, size, true); }

    @nativeFunction(0x9CFBC7E3, 150)
    @I32 sceNetStrcasecmp(@PTR a: Stream | null, @PTR b: Stream | null) { return compareBytes(a, b, Infinity, true, true); }

    @nativeFunction(0xB9085A96, 150)
    @I32 sceNetStrncasecmp(@PTR a: Stream | null, @PTR b: Stream | null, @U32 size: number) { return compareBytes(a, b, size, true, true); }

    @nativeFunction(0xD8722983, 150)
    @U32 sceNetStrlen(@PTR input: Stream | null) { return input?.readStringz().length ?? 0; }

    @nativeFunction(0xBCBE14CF, 150)
    @U32 sceNetStrchr(@U32 input: number, @I32 value: number) { return findByte(this.context.memory, input, value, false); }

    @nativeFunction(0xF48963C6, 150)
    @U32 sceNetStrrchr(@U32 input: number, @I32 value: number) { return findByte(this.context.memory, input, value, true); }

    @nativeFunction(0x80C9F02A, 150)
    @U32 sceNetStrcpy(@U32 destination: number, @PTR source: Stream | null) {
        return writeCString(this.context.memory, destination, source, 0);
    }

    @nativeFunction(0xB5CE388A, 150)
    @U32 sceNetStrncpy(@U32 destination: number, @PTR source: Stream | null, @U32 size: number) {
        return writeCString(this.context.memory, destination, source, 0, size);
    }

    @nativeFunction(0x5705F6F9, 150)
    @U32 sceNetStrcat(@U32 destination: number, @PTR source: Stream | null) {
        const end = findByte(this.context.memory, destination, 0, false);
        return end ? writeCString(this.context.memory, destination, source, end - destination) : 0;
    }
}
