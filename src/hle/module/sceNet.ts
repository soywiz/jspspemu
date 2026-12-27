import {mac2string} from "../../global/utils";
import {Stream} from "../../global/stream";
import {EmulatorContext} from "../../emu/context";
import {SceKernelErrors} from "../SceKernelErrors";
import type {Thread} from '../manager/thread';
import {FBYTES, I32, nativeFunction, PTR, THREAD, U32} from "../utils";

export class sceNet {
	private poolSize = 0;
	constructor(private context: EmulatorContext) { }

	@nativeFunction(0x39AF39A6, 150)
	@I32 sceNetInit(
        @I32 memoryPoolSize: number,
        @I32 calloutprio: number,
        @I32 calloutstack: number,
        @I32 netintrprio: number,
        @I32 netintrstack: number,
        @THREAD thread: Thread
    ) {
		if (memoryPoolSize <= 0) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_MEMSIZE;
		if (calloutprio < 8 || calloutprio > 0x77 || netintrprio < 8 || netintrprio > 0x77) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_PRIORITY;
		this.poolSize = Math.max(0, memoryPoolSize - 0x20);
		thread.manager.clock.advanceMicroseconds(305 + this.poolSize / 640);
		return 0;
	}

	@nativeFunction(0x281928A9, 150)
	@I32 sceNetTerm(@THREAD thread: Thread) {
		this.poolSize = 0;
		thread.manager.clock.advanceMicroseconds(240);
		return 0;
	}

	@nativeFunction(0x50647530, 150)
	@I32 sceNetFreeThreadinfo(@I32 threadId: number) {
		const thread = this.context.threadManager.threadUids.get(threadId);
		if (!thread) return SceKernelErrors.ERROR_NET_INVALID_THREAD;
		this.context.netManager.inet?.freeThreadInfo(thread);
		return 0;
	}

	@nativeFunction(0xAD6844c6, 150)
	@I32 sceNetThreadAbort(@I32 threadId: number) {
		const thread = this.context.threadManager.threadUids.get(threadId);
		if (!thread) return SceKernelErrors.ERROR_NET_INVALID_THREAD;
		this.context.netManager.inet?.abortThread(thread);
		return 0;
	}

	/** Convert string to a Mac address **/
	@nativeFunction(0xD27961C9, 150)
	@I32 sceNetEtherStrton(@PTR text: Stream | null, @PTR mac: Stream | null) {
		if (!text || !mac || mac.available < 6) return 0;
		const bytes = text.readBytes(Math.min(text.available, 17));
		let digit = 0;
		// The PSP samples six pairs at fixed offsets, including after embedded
		// NUL bytes. Keep those reads within the mapped guest memory.
		for (let offset = 0; offset < 17; offset += 3) {
			digit = this.macDigit(bytes[offset] ?? 0) * 16 + this.macDigit(bytes[offset + 1] ?? 0);
			mac.writeUInt8(digit);
		}
		return digit;
	}

	private macDigit(byte: number) {
		if (byte >= 0x30 && byte <= 0x39) return byte - 0x30;
		const upper = byte & ~0x20;
		if (upper >= 0x41 && upper <= 0x5A) return upper - 0x41 + 10;
		return 0x7F;
	}

	/** Convert Mac address to a string **/
	@nativeFunction(0x89360950, 150)
	@I32 sceNetEtherNtostr(@PTR mac: Stream | null, @PTR output: Stream | null) {
		if (!mac || mac.available < 6 || !output || output.available < 18) return 0;
		const text = mac2string(mac.readBytes(6));
		output.writeStringz(text);
		return text.length;
	}

	/** Retrieve the local Mac address **/
	@nativeFunction(0x0BF0A3AE, 150)
	@I32 sceNetGetLocalEtherAddr(@FBYTES(6) macOut: Uint8Array) {
		if (this.context.netManager.adhocGroup === undefined) return SceKernelErrors.ERROR_NET_LOCAL_ADDRESS_UNAVAILABLE;
		macOut.set(this.context.netManager.mac);
		this.context.threadManager.clock.advanceMicroseconds(1.2);
		return 0;
	}

	@nativeFunction(0xCC393E48, 150)
	@I32 sceNetGetMallocStat(@PTR stat: Stream | null) {
		if (!stat || stat.available < 12) return SceKernelErrors.ERROR_NET_INVALID_ARGUMENT;
		stat.writeUInt32(this.poolSize).writeUInt32(this.poolSize).writeUInt32(this.poolSize);
		return 0;
	}
}

export class sceNetIfhandle {
	private dropRate = 0;
	private dropDuration = 0;

	constructor(private context: EmulatorContext) { }

	@nativeFunction(0xFD8585E1, 150, {disableInsideInterrupt: true})
	@I32 sceNetSetDropRate(@U32 rate: number, @U32 duration: number) {
		this.dropRate = rate;
		this.dropDuration = duration;
		return 0;
	}

	@nativeFunction(0xC80181A2, 150, {disableInsideInterrupt: true})
	@I32 sceNetGetDropRate(@U32 rate: number, @U32 duration: number) {
		const memory = this.context.memory;
		if ((rate & 3) === 0 && memory.isValidRange(rate, 4)) memory.sw(rate, this.dropRate ?? 0);
		if ((duration & 3) === 0 && memory.isValidRange(duration, 4)) memory.sw(duration, this.dropDuration ?? 0);
		return 0;
	}
}
