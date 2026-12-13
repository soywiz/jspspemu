import {Stream} from "../../../global/stream";
import {EmulatorContext} from "../../../emu/context";
import {AcceptCallbacks} from "../../../global/utils";
import {I32, nativeFunction, PTR, STRING, THREAD, U32} from "../../utils";
import {Thread} from "../../manager/thread";

export class ThreadManForUser {
	constructor(private context: EmulatorContext) { }

    private get mutexes() { return this.context.threadManager.mutexes; }

	@nativeFunction(0x19CFF145, 380, {disableInsideInterrupt: true})
	@I32 sceKernelCreateLwMutex(@U32 address: number, @STRING name: string | null, @U32 attributes: number,
	                          @I32 count: number, @PTR options: Stream | null, @THREAD thread: Thread) {
		return this.context.threadManager.lwMutexes.create(thread, address, name, attributes, count);
	}

	@nativeFunction(0x60107536, 380, {disableInsideInterrupt: true})
	@I32 sceKernelDeleteLwMutex(@U32 address: number, @THREAD thread: Thread) {
		return thread.rescheduleAfterWake(this.context.threadManager.lwMutexes.delete(address, thread.priority));
	}

	@nativeFunction(0x4C145944, 380)
	@I32 sceKernelReferLwMutexStatusByID(@I32 uid: number, @PTR info: Stream | null) {
		return this.context.threadManager.lwMutexes.refer(uid, info);
	}

    @nativeFunction(0xB7D098C6, 150)
    @I32 sceKernelCreateMutex(@THREAD thread: Thread, @STRING name: string | null, @U32 attributes: number, @I32 count: number) {
        return this.mutexes.create(thread, name, attributes, count);
    }

    @nativeFunction(0xF8170FBE, 150)
    @I32 sceKernelDeleteMutex(@THREAD thread: Thread, @I32 id: number) {
        return thread.rescheduleAfterWake(this.mutexes.delete(id, thread.priority));
    }

    @nativeFunction(0xB011B11F, 150, {disableInsideInterrupt: true})
    @I32 sceKernelLockMutex(@THREAD thread: Thread, @I32 id: number, @I32 count: number, @PTR timeout: Stream | null) {
        return this.mutexes.lock(thread, id, count, timeout, AcceptCallbacks.NO);
    }

    @nativeFunction(0x5BF4DD27, 150, {disableInsideInterrupt: true})
    @I32 sceKernelLockMutexCB(@THREAD thread: Thread, @I32 id: number, @I32 count: number, @PTR timeout: Stream | null) {
        return this.mutexes.lock(thread, id, count, timeout, AcceptCallbacks.YES,
            this.context.callbackManager.hasPendingFor(thread));
    }

    @nativeFunction(0x0DDCD2C9, 150)
    @I32 sceKernelTryLockMutex(@THREAD thread: Thread, @I32 id: number, @I32 count: number) {
        return this.mutexes.tryLock(thread, id, count);
    }

    @nativeFunction(0x6B30100F, 150)
    @I32 sceKernelUnlockMutex(@THREAD thread: Thread, @I32 id: number, @I32 count: number) {
        return thread.rescheduleAfterWake(this.mutexes.unlock(thread, id, count));
    }

    @nativeFunction(0x87D9223C, 150)
    @I32 sceKernelCancelMutex(@THREAD thread: Thread, @I32 id: number, @I32 count: number, @PTR output: Stream | null) {
        return thread.rescheduleAfterWake(this.mutexes.cancel(thread, id, count, output));
    }

    @nativeFunction(0xA9C2CB9A, 150)
    @I32 sceKernelReferMutexStatus(@I32 id: number, @PTR output: Stream | null) {
        return this.mutexes.refer(id, output);
    }
}
