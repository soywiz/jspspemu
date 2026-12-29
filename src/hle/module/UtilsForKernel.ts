import {Memory} from "../../core/memory";
import {CpuState} from "../../core/cpu/cpu_core";
import {EmulatorContext} from "../../emu/context";
import {inflateRawWithSize} from "../../format/zlib";
import {Stream} from "../../global/stream";
import {SceKernelErrors} from "../SceKernelErrors";
import {CPUSTATE, I32, I64, nativeFunction, PTR, U32, VOID} from "../utils";
import {UtilsForUser} from "./UtilsForUser";
import {sceDeflt} from "./sceDeflt";

export class UtilsForKernel {
	constructor(private context: EmulatorContext) { }

    private get user() {
        return this.context.moduleManager.getByName('UtilsForUser').getInstance(UtilsForUser)!;
    }

	@nativeFunction(0x34B9FA9E, 150)
	@U32 sceKernelDcacheWritebackInvalidateRange(@U32 pointer: number, @U32 size: number) {
		return UtilsForUser.writebackInvalidateDataRange(this.context.memory, pointer & Memory.MASK, size);
	}

	@nativeFunction(0x80001C4C, 150)
	@nativeFunction(0x740DF7F0, 420)
	@I32 sceKernelDcacheProbe(@U32 address: number) { return this.user.sceKernelDcacheProbe(address); }

    @nativeFunction(0x77DFF087, 260)
    @nativeFunction(0xDBBE9A46, 420)
    @I32 sceKernelDcacheProbeRange(@U32 address: number, @U32 size: number) {
        return this.user.sceKernelDcacheProbeRange(address, size);
    }

    @nativeFunction(0x16641D70, 150)
    @nativeFunction(0x515B4FAF, 660)
    @I64 sceKernelDcacheReadTag(@U32 address: number, @CPUSTATE state: CpuState) {
        return state.readCacheTags(address, false, false);
    }

	@nativeFunction(0xC2DF770E, 150)
	@VOID sceKernelIcacheInvalidateRange(@U32 address: number, @U32 size: number) {
		this.context.currentInstructionCache.invalidateGuestRange(address, size);
	}

    @nativeFunction(0x920F104A, 150)
    @I32 sceKernelIcacheInvalidateAll(@CPUSTATE state: CpuState) {
        state.icache.invalidateGuestAll();
        return 0;
    }

    @nativeFunction(0x4FD31C9D, 150, {observesInstructionCache: true})
    @nativeFunction(0xF0155BCA, 420, {observesInstructionCache: true})
    @I32 sceKernelIcacheProbe(@U32 address: number, @CPUSTATE state: CpuState) {
        return this.user.sceKernelIcacheProbe(address, state);
    }

    @nativeFunction(0xFB05FAD0, 150, {observesInstructionCache: true})
    @nativeFunction(0x5C7F2B1A, 660, {observesInstructionCache: true})
    @I64 sceKernelIcacheReadTag(@U32 address: number, @CPUSTATE state: CpuState) {
        return state.readCacheTags(address, true, false);
    }

    @nativeFunction(0x3EE30821, 150)
    @U32 sceKernelDcacheWritebackRange(@U32 pointer: number, @U32 size: number) {
        return this.user.sceKernelDcacheWritebackRange(pointer & Memory.MASK, size);
    }

    @nativeFunction(0x79D1C3FA, 150)
    @U32 sceKernelDcacheWritebackAll() { return this.user.sceKernelDcacheWritebackAll(); }

    @nativeFunction(0xBFA98062, 150)
    @U32 sceKernelDcacheInvalidateRange(@U32 pointer: number, @I32 size: number) {
        return this.user.sceKernelDcacheInvalidateRange(pointer & Memory.MASK, size);
    }

    @nativeFunction(0xB435DEC5, 150)
    @U32 sceKernelDcacheWritebackInvalidateAll() { return this.user.sceKernelDcacheWritebackInvalidateAll(); }

    @nativeFunction(0x840259F1, 150)
    @I32 sceKernelUtilsSha1Digest(@PTR input: Stream | null, @U32 size: number, @PTR output: Stream | null) {
        return this.user.sceKernelUtilsSha1Digest(input, size, output);
    }

    @nativeFunction(0xE8DB3CE6, 150)
    @I32 sceKernelDeflateDecompress(@U32 output: number, @I32 size: number, @U32 input: number, @U32 next: number) {
        const memory = this.context.memory;
        const sourceSize = memory.validRangeSize(input);
        if (!sourceSize || !memory.isValidRange(output, size) || (next && !memory.isValidRange(next, 4))) {
            return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR;
        }
        try {
            const {data, bytesRead} = inflateRawWithSize(memory.getPointerU8Array(input, sourceSize), size);
            memory.writeUint8Array(output, data);
            if (next) memory.writeInt32(next, input + bytesRead);
            return data.length;
        } catch {
            return SceKernelErrors.ERROR_ERROR;
        }
    }

    @nativeFunction(0x78934841, 150)
    @I32 sceKernelGzipDecompress(@U32 output: number, @I32 size: number, @U32 input: number, @U32 checksum: number) {
        const compression = this.context.moduleManager.getByName('sceDeflt').getInstance(sceDeflt)!;
        return compression.sceGzipDecompress(output, size, input, checksum);
    }

    @nativeFunction(0x23A0C5BA, 150)
    @I32 sceKernelRegisterRtcFunc(@CPUSTATE state: CpuState, @U32 clock: number, @U32 time: number,
        @U32 gettimeofday: number, @U32 tick: number) {
        for (const address of [clock, time, gettimeofday, tick]) {
            if (address && ((address & 3) || !state.memory.isValidRange(address, 4))) {
                return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR;
            }
        }
        this.context.rtc.kernelFunctions = {clock, time, gettimeofday, tick, gp: state.GP};
        return 0;
    }

    @nativeFunction(0x41887EF4, 150)
    @I32 sceKernelReleaseRtcFunc() {
        this.context.rtc.kernelFunctions = undefined;
        return 0;
    }
}
