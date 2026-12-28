import {Stream} from "../../global/stream";
import {SceKernelErrors} from "../SceKernelErrors";
import {EmulatorContext} from "../../emu/context";
import {md5Hash, sha1Hash} from "../manager/hash";
import {CPUSTATE, I32, MEMORY, nativeFunction, PTR, U32} from "../utils";
import {Memory} from "../../core/memory";
import {DataCacheOperation} from '../../core/cpu_data_cache';
import {CpuState} from '../../core/cpu/cpu_core';

const MT_STATE_WORDS = 624;
const MT_CONTEXT_BYTES = (1 + MT_STATE_WORDS) * 4;

function twistMtWord(state: Uint32Array, index: number) {
    const word = (state[index] & 0x80000000) | (state[(index + 1) % MT_STATE_WORDS] & 0x7fffffff);
    state[index] = state[(index + 397) % MT_STATE_WORDS] ^ (word >>> 1) ^ ((word & 1) ? 0x9908b0df : 0);
}

export class UtilsForUser {
	constructor(private context: EmulatorContext) { }

    @nativeFunction(0x9E5C5086, 150)
    @I32 sceKernelUtilsMd5BlockInit(@PTR context: Stream | null) {
        return md5Hash.init(context);
    }

    @nativeFunction(0x61E1E525, 150)
    @I32 sceKernelUtilsMd5BlockUpdate(@PTR context: Stream | null, @PTR input: Stream | null, @U32 size: number) {
        return md5Hash.update(context, input, size);
    }

    @nativeFunction(0xB8D24E78, 150)
    @I32 sceKernelUtilsMd5BlockResult(@PTR context: Stream | null, @PTR output: Stream | null) {
        return md5Hash.result(context, output);
    }

    @nativeFunction(0xC8186A58, 150)
    @I32 sceKernelUtilsMd5Digest(@PTR input: Stream | null, @U32 size: number, @PTR output: Stream | null) {
        return md5Hash.digest(input, size, output);
    }

    @nativeFunction(0xF8FCD5BA, 150)
    @I32 sceKernelUtilsSha1BlockInit(@PTR context: Stream | null) {
        return sha1Hash.init(context);
    }

    @nativeFunction(0x346F6DA8, 150)
    @I32 sceKernelUtilsSha1BlockUpdate(@PTR context: Stream | null, @PTR input: Stream | null, @U32 size: number) {
        return sha1Hash.update(context, input, size);
    }

    @nativeFunction(0x585F1C09, 150)
    @I32 sceKernelUtilsSha1BlockResult(@PTR context: Stream | null, @PTR output: Stream | null) {
        return sha1Hash.result(context, output);
    }

    @nativeFunction(0x840259F1, 150)
    @I32 sceKernelUtilsSha1Digest(@PTR input: Stream | null, @U32 size: number, @PTR output: Stream | null) {
        return sha1Hash.digest(input, size, output);
    }

	@nativeFunction(0xC2DF770E, 150)
	@I32 sceKernelIcacheInvalidateRange(@U32 address: number, @I32 size: number) {
		if (size > 0) this.context.currentInstructionCache.invalidateGuestRange(address, size);
		return 0;
	}

	@nativeFunction(0x920F104A, 150)
	@I32 sceKernelIcacheInvalidateAll() {
		this.context.currentInstructionCache.invalidateAll();
		return 0;
	}

	@nativeFunction(0x91E4F6A7, 150)
	@U32 sceKernelLibcClock(@CPUSTATE state: CpuState) {
        const handlers = this.context.rtc.kernelFunctions;
        if (handlers?.clock) return this.context.interop.execute(state, handlers.clock, [], handlers.gp);
		return Math.floor(this.context.threadManager.clock.microseconds);
	}

    @nativeFunction(0x27CC57F0, 150)
    @U32 sceKernelLibcTime(@PTR pointer: Stream, @CPUSTATE state: CpuState) {
        const handlers = this.context.rtc.kernelFunctions;
        if (handlers?.time) return this.context.interop.execute(state, handlers.time, [state.getGPR(4)], handlers.gp);
		if (pointer == Stream.INVALID) return 0;

        const result = (this.context.rtc.getCurrentUnixSeconds()) | 0;
        if (pointer) pointer.writeInt32(result);
		return result;
	}

    @nativeFunction(0xBDBFCA89, 150)
    @I32 sceKernelRtcGetTick(@CPUSTATE state: CpuState, @U32 address: number) {
        const handlers = this.context.rtc.kernelFunctions;
        if (!handlers?.tick) return SceKernelErrors.ERROR_NOT_INITIALIZED;
        return this.context.interop.execute(state, handlers.tick, [address], handlers.gp);
    }

	@nativeFunction(0x37FB5C42, 150)
	@U32 sceKernelGetGPI() {
		return this.context.debugSwitches & 0xff;
	}

	@nativeFunction(0xE860E75E, 150)
	@U32 sceKernelUtilsMt19937Init(@MEMORY memory: Memory, @U32 contextPtr: number, @U32 seed: number) {
        if ((contextPtr & 3) !== 0 || !memory.isValidAddress(contextPtr) ||
            !memory.isValidAddress(contextPtr + MT_CONTEXT_BYTES - 1)) return SceKernelErrors.ERROR_INVALID_POINTER;
        const context = memory.getPointerU32Array(contextPtr, MT_CONTEXT_BYTES);
        const state = context.subarray(1);
        context[0] = 0;
        state[0] = seed;
        for (let i = 1; i < MT_STATE_WORDS; i++) {
            const previous = state[i - 1];
            state[i] = Math.imul(1812433253, previous ^ (previous >>> 30)) + i;
        }
        for (let i = 0; i < MT_STATE_WORDS; i++) twistMtWord(state, i);
        return 0;
    }

	@nativeFunction(0x06FB8A63, 150)
	@U32 sceKernelUtilsMt19937UInt(@MEMORY memory: Memory, @U32 contextPtr: number) {
        if ((contextPtr & 3) !== 0 || !memory.isValidAddress(contextPtr) ||
            !memory.isValidAddress(contextPtr + MT_CONTEXT_BYTES - 1)) return 0;
        const context = memory.getPointerU32Array(contextPtr, MT_CONTEXT_BYTES);
        const state = context.subarray(1);
        const index = context[0] % MT_STATE_WORDS;
        let value = state[index];
        twistMtWord(state, index);
        context[0] = (index + 1) % MT_STATE_WORDS;
        value ^= value >>> 11;
        value ^= (value << 7) & 0x9d2c5680;
        value ^= (value << 15) & 0xefc60000;
        return (value ^ (value >>> 18)) >>> 0;
    }

    @nativeFunction(0x71EC4271, 150, {doNotWait: true})
	@U32 sceKernelLibcGettimeofday(@I32 timevalPtr: number, @I32 timezonePtr: number, @CPUSTATE state: CpuState) {
        const handlers = this.context.rtc.kernelFunctions;
        if (handlers?.gettimeofday) {
            return this.context.interop.execute(state, handlers.gettimeofday, [timevalPtr, timezonePtr], handlers.gp);
        }
		if (timevalPtr) {
            const totalMilliseconds = Date.now()
            const totalSeconds = Math.floor(totalMilliseconds / 1000)
            const milliseconds = Math.floor(totalMilliseconds % 1000)
            const microseconds = milliseconds * 1000
            this.context.memory.writeInt32(timevalPtr, totalSeconds)
            this.context.memory.writeInt32(timevalPtr + 4, microseconds)
        }

        if (timezonePtr) {
            const minutesWest = 0
            const dstTime = 0
            this.context.memory.writeInt32(timezonePtr, minutesWest)
            this.context.memory.writeInt32(timezonePtr + 4, dstTime)
        }

        return 0
	}

	@nativeFunction(0x34B9FA9E, 150)
	@U32 sceKernelDcacheWritebackInvalidateRange(@U32 pointer: number, @U32 size: number) {
		return UtilsForUser.writebackInvalidateDataRange(this.context.memory, pointer, size);
	}

	@nativeFunction(0x80001C4C, 150)
	@I32 sceKernelDcacheProbe(@U32 address: number) { return Number(this.context.memory.probeDataCache(address)); }

	static writebackInvalidateDataRange(memory: Memory, pointer: number, size: number) {
		if (size > 0x7FFFFFFF) return SceKernelErrors.ERROR_INVALID_SIZE;
		if (pointer >= 0x80000000) return SceKernelErrors.ERROR_INVALID_POINTER;
		memory.maintainDataCache(DataCacheOperation.WritebackInvalidate, pointer, size);
		memory.invalidateDataRange.dispatch(pointer, pointer + size);
		return 0;
	}

	@nativeFunction(0x3EE30821, 150)
    @U32 sceKernelDcacheWritebackRange(@U32 pointer: number, @U32 size: number) {
		//console.log('sceKernelDcacheWritebackRange');
		if (size > 0x7FFFFFFF) return SceKernelErrors.ERROR_INVALID_SIZE;
		if (pointer >= 0x80000000) return SceKernelErrors.ERROR_INVALID_POINTER;
		this.context.memory.maintainDataCache(DataCacheOperation.Writeback, pointer, size);
		this.context.memory.invalidateDataRange.dispatch(pointer, pointer + size);
		return 0;
	}

	@nativeFunction(0x79D1C3FA, 150)
    @U32 sceKernelDcacheWritebackAll() {
		//console.log('sceKernelDcacheWritebackAll');
		this.context.memory.maintainDataCache(DataCacheOperation.Writeback);
		this.context.memory.invalidateDataAll.dispatch();
		return 0;
	}

	@nativeFunction(0xBFA98062, 150)
    @U32 sceKernelDcacheInvalidateRange(@U32 pointer: number, @I32 size: number) {
        const end = pointer + size;
        if (size < 0 || end >= 0x80000000) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR;
        if (size === 0) return 0;
        if ((pointer | size) & 63) return SceKernelErrors.ERROR_KERNEL_NOT_CACHE_ALIGNED;
        this.context.memory.maintainDataCache(DataCacheOperation.Invalidate, pointer, size);
        this.context.memory.invalidateDataRange.dispatch(pointer, end);
        return 0;
    }
		
	@nativeFunction(0xB435DEC5, 150)
    @U32 sceKernelDcacheWritebackInvalidateAll() {
		//console.log('sceKernelDcacheWritebackInvalidateAll');
		this.context.memory.maintainDataCache(DataCacheOperation.WritebackInvalidate);
		this.context.memory.invalidateDataAll.dispatch();
		return 0;
	}

	@nativeFunction(0x6AD345D7, 150)
    @U32 sceKernelSetGPO(@U32 value: number) {
		this.context.debugLeds = value & 0xff;
		return 0;
	}
}
