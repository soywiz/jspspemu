import {Stream} from "../../global/stream";
import {SceKernelErrors} from "../SceKernelErrors";
import {EmulatorContext} from "../../emu/context";
import {md5Hash, sha1Hash} from "../manager/hash";
import {getMt19937Context, initMt19937, nextMt19937} from '../manager/mt19937';
import {CPUSTATE, I32, I64, MEMORY, nativeFunction, PTR, U32} from "../utils";
import {Memory} from "../../core/memory";
import {DataCacheOperation} from '../../core/cpu_data_cache';
import {CpuState} from '../../core/cpu/cpu_core';
import {AllegrexCacheTag} from '../../core/cpu_cache_tag';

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
		this.context.currentInstructionCache.invalidateGuestAll();
		return 0;
	}

    @nativeFunction(0x4FD31C9D, 150, {observesInstructionCache: true})
    @nativeFunction(0xF0155BCA, 420, {observesInstructionCache: true})
    @I32 sceKernelIcacheProbe(@U32 address: number, @CPUSTATE state: CpuState) {
        const tags = state.memory.instructionCacheTags;
        tags?.observe();
        return Number(tags?.hasLine(address) ?? false);
    }

    @nativeFunction(0xFB05FAD0, 150, {observesInstructionCache: true})
    @nativeFunction(0x5C7F2B1A, 660, {observesInstructionCache: true})
    @I64 sceKernelIcacheReadTag(@U32 address: number, @CPUSTATE state: CpuState) {
        return state.readCacheTags(address, true, true);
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
        const context = getMt19937Context(memory, contextPtr);
        if (!context) return SceKernelErrors.ERROR_INVALID_POINTER;
        initMt19937(context, seed);
        return 0;
    }

	@nativeFunction(0x06FB8A63, 150)
	@U32 sceKernelUtilsMt19937UInt(@MEMORY memory: Memory, @U32 contextPtr: number) {
        const context = getMt19937Context(memory, contextPtr);
        return context ? nextMt19937(context) : 0;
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
	@nativeFunction(0x740DF7F0, 420)
	@I32 sceKernelDcacheProbe(@U32 address: number) {
        const memory = this.context.memory;
        const mask = AllegrexCacheTag.AddressMask | AllegrexCacheTag.Valid;
        const key = (address >>> 13) | AllegrexCacheTag.Valid;
        const low = memory.readDataCacheTag(address, 0), high = memory.readDataCacheTag(address, 1);
        const tag = (low & mask) === key ? low : (high & mask) === key ? high : 0;
        return tag & AllegrexCacheTag.Dirty ? 2 : Number(tag !== 0);
    }

    @nativeFunction(0x77DFF087, 260)
    @nativeFunction(0xDBBE9A46, 420)
    @I32 sceKernelDcacheProbeRange(@U32 address: number, @U32 size: number) {
        return this.context.memory.probeDataCacheRange(address, size);
    }

    @nativeFunction(0x16641D70, 150)
    @nativeFunction(0x515B4FAF, 660)
    @I64 sceKernelDcacheReadTag(@U32 address: number, @CPUSTATE state: CpuState) {
        return state.readCacheTags(address, false, true);
    }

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
