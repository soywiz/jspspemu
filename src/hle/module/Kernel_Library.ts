import {AcceptCallbacks} from "../../global/utils";
import {Stream} from "../../global/stream";
import {EmulatorContext} from "../../emu/context";
import {CPUSTATE, I32, nativeFunction, PTR, THREAD, U32} from "../utils";
import {Thread} from "../manager/thread";
import {CpuState} from "../../core/cpu/cpu_core";
import {Memory} from "../../core/memory";

export class Kernel_Library {
	constructor(private context: EmulatorContext) { }

	@nativeFunction(0x293B45B8, 150)
	@I32 sceKernelGetThreadId(@THREAD thread: Thread) {
		return thread.id;
	}

    @nativeFunction(0xFA835CDE, 150)
    @U32 sceKernelGetTlsAddr(@THREAD thread: Thread, @I32 id: number) {
        return this.context.threadManager.tlsPools.address(thread, id);
    }

	@nativeFunction(0xDC692EE3, 380, {disableInsideInterrupt: true})
	@I32 sceKernelTryLockLwMutex(@U32 address: number, @I32 count: number, @THREAD thread: Thread) {
		return this.context.threadManager.lwMutexes.tryLock(thread, address, count, false);
	}

	@nativeFunction(0x37431849, 600, {disableInsideInterrupt: true})
	@I32 sceKernelTryLockLwMutex600(@U32 address: number, @I32 count: number, @THREAD thread: Thread) {
		return this.context.threadManager.lwMutexes.tryLock(thread, address, count, true);
	}

	@nativeFunction(0xBEA46419, 380, {disableInsideInterrupt: true})
	@I32 sceKernelLockLwMutex(@U32 address: number, @I32 count: number, @PTR timeout: Stream | null, @THREAD thread: Thread) {
		return this.context.threadManager.lwMutexes.lock(thread, address, count, timeout, AcceptCallbacks.NO);
	}

	@nativeFunction(0x1FC64E09, 380, {disableInsideInterrupt: true})
	@I32 sceKernelLockLwMutexCB(@U32 address: number, @I32 count: number, @PTR timeout: Stream | null, @THREAD thread: Thread) {
		return this.context.threadManager.lwMutexes.lock(thread, address, count, timeout, AcceptCallbacks.YES);
	}

	@nativeFunction(0x15B6446B, 380, {disableInsideInterrupt: true})
	@I32 sceKernelUnlockLwMutex(@U32 address: number, @I32 count: number, @THREAD thread: Thread) {
		return thread.rescheduleAfterWake(this.context.threadManager.lwMutexes.unlock(thread, address, count));
	}

	@nativeFunction(0xC1734599, 380)
	@I32 sceKernelReferLwMutexStatus(@U32 address: number, @PTR info: Stream | null) {
		return this.context.threadManager.lwMutexes.referWorkArea(address, info);
	}

	@nativeFunction(0x092968F4, 150, {doNotWait: true})
	@U32 sceKernelCpuSuspendIntr() {
		return this.context.interruptManager.suspend();
	}

	@nativeFunction(0x5F10D406, 150, {doNotWait: true})
	@nativeFunction(0x3B84732D, 150, {doNotWait: true})
	@U32 sceKernelCpuResumeIntr(@U32 flags: number, @CPUSTATE state: CpuState) {
        const interrupts = this.context.interruptManager;
		const wasEnabled = interrupts.enabled;
		interrupts.resume(flags);
		interrupts.execute(state);
		if (!wasEnabled && interrupts.enabled && state.thread) {
			state.thread.rescheduleAfterWake(this.context.threadManager.hasPreemptingWork(state.thread));
		}
		return 0;
	}

	@nativeFunction(0xB55249D2, 150)
	@I32 sceKernelIsCpuIntrEnable() {
		return Number(this.context.interruptManager.enabled);
	}

	@nativeFunction(0x47A0B729, 150)
	@I32 sceKernelIsCpuIntrSuspended(@I32 flags: number) {
		return Number(flags === 0);
	}

	@nativeFunction(0xA089ECA4, 150)
	@U32 sceKernelMemset(@U32 address: number, @I32 value: number, @I32 size: number) {
		this.context.memory.memset(address, value, size);
		return address;
	}

	@nativeFunction(0x1839852A, 150)
	@U32 sceKernelMemcpy(@U32 dst: number, @U32 src: number, @I32 size: number) {
		const memory = this.context.memory;
		const delta = (dst & Memory.MASK) - (src & Memory.MASK);
		if (delta > 0 && delta < size) {
			// With overlapping buffers, PSP's forward copy can read previously copied bytes.
			const source = memory.getPointerU8Array(src & Memory.MASK, size);
			const target = memory.getPointerU8Array(dst & Memory.MASK, size);
			const whole = size - size % 8;
			for (let offset = 0; offset < whole; offset += 8) target.set(source.subarray(offset, offset + 8), offset);
			for (let offset = whole; offset < size; offset++) target[offset] = source[offset];
		} else {
			memory.copy(src, dst, size);
		}
		return dst;
	}
}
