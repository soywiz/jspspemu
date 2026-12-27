import {CpuState} from "../../core/cpu/cpu_core";
import {EmulatorContext} from "../../emu/context";
import {Integer64} from "../../global/int64";
import {Stream} from "../../global/stream";
import {asciiLower, asciiType, asciiUpper, compareBytes, findByte, parseInteger, writeCString} from "../libc";
import {printfToBuffer} from "../printf";
import {CPUSTATE, I32, I64, nativeFunction, PTR, U32, VOID} from "../utils";

export class SysclibForKernel {
    constructor(private context: EmulatorContext) {}

    @nativeFunction(0xAB7592FF, 150)
    @U32 memcpy(@U32 destination: number, @U32 source: number, @U32 size: number) {
        const memory = this.context.memory;
        if (size && memory.isValidRange(source, size) && memory.isValidRange(destination, size)) {
            memory.copy(source, destination, size);
        }
        return destination;
    }

    @nativeFunction(0xA48D2592, 150)
    @U32 memmove(@U32 destination: number, @U32 source: number, @U32 size: number) {
        this.memcpy(destination, source, size);
        return 0;
    }

    @nativeFunction(0x10F3BB61, 150)
    @U32 memset(@U32 destination: number, @I32 value: number, @U32 size: number) {
        const memory = this.context.memory;
        if (size && memory.isValidRange(destination, size)) memory.memset(destination, value, size);
        return destination;
    }

    @nativeFunction(0x86FEFCE9, 150)
    @VOID bzero(@U32 destination: number, @U32 size: number) { this.memset(destination, 0, size); }

    @nativeFunction(0x81D0D1F7, 150)
    @I32 memcmp(@PTR a: Stream | null, @PTR b: Stream | null, @U32 count: number) {
        return compareBytes(a, b, count, false);
    }

    @nativeFunction(0xC0AB8932, 150)
    @I32 strcmp(@PTR a: Stream | null, @PTR b: Stream | null) { return compareBytes(a, b, Infinity, true); }

    @nativeFunction(0x7AB35214, 150)
    @I32 strncmp(@PTR a: Stream | null, @PTR b: Stream | null, @U32 count: number) {
        return compareBytes(a, b, count, true);
    }

    @nativeFunction(0xEC6F1CF2, 150)
    @U32 strcpy(@U32 destination: number, @PTR source: Stream | null) {
        writeCString(this.context.memory, destination, source, 0);
        return destination;
    }

    @nativeFunction(0xB49A7697, 150)
    @U32 strncpy(@U32 destination: number, @PTR source: Stream | null, @U32 count: number) {
        return writeCString(this.context.memory, destination, source, 0, count);
    }

    @nativeFunction(0x476FD94A, 150)
    @U32 strcat(@U32 destination: number, @PTR source: Stream | null) {
        const memory = this.context.memory;
        const end = findByte(memory, destination, 0, false);
        if (end) writeCString(memory, destination, source, end - destination);
        return destination;
    }

    @nativeFunction(0x0D188658, 150)
    @U32 strstr(@U32 address: number, @PTR pattern: Stream | null) {
        const memory = this.context.memory;
        if (!pattern || !pattern.available || !memory.isValidRange(address, 1)) return 0;
        const index = memory.getPointerStream(address)!.readStringz().indexOf(pattern.readStringz());
        return index >= 0 ? address + index : 0;
    }

    @nativeFunction(0xB1DC2AE8, 150)
    @U32 strchr(@U32 address: number, @I32 value: number) { return findByte(this.context.memory, address, value, false); }

    @nativeFunction(0x4C0E0274, 150)
    @U32 strrchr(@U32 address: number, @I32 value: number) { return findByte(this.context.memory, address, value, true); }

    @nativeFunction(0x52DF196C, 150)
    @U32 strlen(@PTR input: Stream | null) { return input?.readStringz().length ?? 0; }

    @nativeFunction(0x90C5573D, 150)
    @U32 strnlen(@PTR input: Stream | null, @U32 maximum: number) {
        if (!input) return 0;
        const count = Math.min(input.available, maximum);
        for (let i = 0; i < count; i++) {
            if (input.readUInt8() === 0) return i;
        }
        return count;
    }

    private number(address: number, end: Stream | null, radix: number, signed: boolean) {
        const memory = this.context.memory;
        if (!memory.isValidRange(address, 1)) return 0;
        const result = parseInteger(memory.getPointerStream(address)!.readStringz(), radix, signed);
        if (end && end.available >= 4) end.writeUInt32(address + result.end);
        return result.value;
    }

    @nativeFunction(0x47DD934D, 150)
    @I32 strtol(@U32 address: number, @PTR end: Stream | null, @I32 radix: number) {
        return this.number(address, end, radix, true);
    }

    @nativeFunction(0x6A7900E1, 150)
    @U32 strtoul(@U32 address: number, @PTR end: Stream | null, @I32 radix: number) {
        return this.number(address, end, radix, false);
    }

    @nativeFunction(0x32C767F2, 150)
    @I32 look_ctype_table(@I32 value: number) { return asciiType(value); }

    @nativeFunction(0x3EC5BBF6, 150)
    @I32 tolower(@I32 value: number) { return asciiLower(value); }

    @nativeFunction(0xCE2F7487, 150)
    @I32 toupper(@I32 value: number) { return asciiUpper(value); }

    @nativeFunction(0x7661E728, 150)
    @I32 sprintf(@CPUSTATE state: CpuState, @PTR output: Stream | null, @PTR format: Stream | null) {
        return printfToBuffer(state, output, format, 2);
    }

    @nativeFunction(0xC2145E80, 150)
    @I32 snprintf(@CPUSTATE state: CpuState, @PTR output: Stream | null, @U32 size: number, @PTR format: Stream | null) {
        return printfToBuffer(state, output, format, 3, size);
    }

    @nativeFunction(0x7DEE14DE, 150)
    @I64 __udivdi3(@I64 numerator: Integer64, @I64 denominator: Integer64) {
        return denominator.isZero() ? Integer64.fromBits(-1, -1) : numerator.divideUnsigned(denominator).quotient;
    }

    @nativeFunction(0x5E8E5F42, 150)
    @I64 __umoddi3(@I64 numerator: Integer64, @I64 denominator: Integer64) {
        return denominator.isZero() ? numerator : numerator.divideUnsigned(denominator).remainder;
    }
}
