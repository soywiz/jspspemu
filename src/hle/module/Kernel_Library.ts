import {AcceptCallbacks, PromiseFast} from "../../global/utils";
import {Stream} from "../../global/stream";
import {EmulatorContext} from "../../emu/context";
import {I32, nativeFunction, PTR, THREAD, U32} from "../utils";
import {Thread} from "../manager/thread";

export class Kernel_Library {
	constructor(private context: EmulatorContext) { }

	@nativeFunction(0x293B45B8, 150)
	@I32 sceKernelGetThreadId(@THREAD thread: Thread) {
		return thread.id;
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
		return this.context.threadManager.lwMutexes.unlock(thread, address, count);
	}

	@nativeFunction(0xC1734599, 380)
	@I32 sceKernelReferLwMutexStatus(@U32 address: number, @PTR info: Stream | null) {
		return this.context.threadManager.lwMutexes.referWorkArea(address, info);
	}

	@nativeFunction(0x092968F4, 150)
	@U32 sceKernelCpuSuspendIntr() {
		return PromiseFast.resolve(this.context.interruptManager.suspend());
	}

	@nativeFunction(0x5F10D406, 150)
	@U32 sceKernelCpuResumeIntr(@THREAD thread:Thread, @U32 flags: number): any {
		this.context.interruptManager.resume(flags);
		//return 0;
		//throw(new CpuBreakException());
		//thread.state.V0 = 0;
		//throw (new CpuBreakException());
		thread.sceKernelCpuResumeIntrCount++;
		if (thread.sceKernelCpuResumeIntrCount >= 3) {
			thread.sceKernelCpuResumeIntrCount = 0;
			return PromiseFast.resolve(0);
			//return thread.delayMicrosecondsAsync(1000);
		} else {
			return PromiseFast.resolve(0);
		}
	}

	@nativeFunction(0xA089ECA4, 150)
	@U32 sceKernelMemset(@U32 address: number, @I32 value: number, @I32 size: number) {
		this.context.memory.memset(address, value, size);
		return address;
	}

	@nativeFunction(0x1839852A, 150)
	@U32 sceKernelMemcpy(@U32 dst: number, @U32 src: number, @I32 size: number) {
		this.context.memory.copy(src, dst, size);
		return dst;
	}
}
