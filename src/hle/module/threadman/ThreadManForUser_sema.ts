import {AcceptCallbacks} from "../../../global/utils";
import {Stream} from "../../../global/stream";
import {SceKernelErrors} from "../../SceKernelErrors";
import {EmulatorContext} from "../../../emu/context";
import {I32, nativeFunction, PTR, STRING, THREAD, U32} from "../../utils";
import {Thread} from "../../manager/thread";

export class ThreadManForUser {
    constructor(private context: EmulatorContext) { }

    private get semaphores() { return this.context.threadManager.semaphores; }

    @nativeFunction(0xD6DA4BA1, 150)
    @I32 sceKernelCreateSema(@STRING name: string | null, @U32 attributes: number, @I32 initial: number, @I32 maximum: number) {
        return this.semaphores.create(name, attributes, initial, maximum);
    }

    @nativeFunction(0x28B6489C, 150)
    @I32 sceKernelDeleteSema(@THREAD thread: Thread, @I32 id: number) {
        return thread.rescheduleAfterWake(this.semaphores.delete(id, thread.priority));
    }

    @nativeFunction(0x8FFDF9A2, 150)
    @I32 sceKernelCancelSema(@THREAD thread: Thread, @I32 id: number, @I32 count: number, @PTR numWaiting: Stream | null) {
        return thread.rescheduleAfterWake(this.semaphores.cancel(id, count, numWaiting, thread.priority));
    }

    wait(thread: Thread, id: number, count: number, timeout: Stream | null, callbacks: AcceptCallbacks, finish?: (result: number) => void) {
        if (thread.state.insideInterrupt) return SceKernelErrors.ERROR_KERNEL_CANNOT_BE_CALLED_FROM_INTERRUPT;
        if (!thread.manager.dispatchEnabled || !this.context.interruptManager.enabled) {
            return SceKernelErrors.ERROR_KERNEL_WAIT_CAN_NOT_WAIT;
        }
        const pending = callbacks === AcceptCallbacks.YES && this.context.callbackManager.hasPendingFor(thread);
        thread.manager.clock.advance(1000);
        return this.semaphores.wait(thread, id, count, timeout, callbacks, pending, finish);
    }

    @nativeFunction(0x6D212BAC, 150)
    @I32 sceKernelWaitSemaCB(@THREAD thread: Thread, @I32 id: number, @I32 count: number, @PTR timeout: Stream | null) {
        return this.wait(thread, id, count, timeout, AcceptCallbacks.YES);
    }

    @nativeFunction(0x4E3A1105, 150)
    @I32 sceKernelWaitSema(@THREAD thread: Thread, @I32 id: number, @I32 count: number, @PTR timeout: Stream | null) {
        return this.wait(thread, id, count, timeout, AcceptCallbacks.NO);
    }

    @nativeFunction(0xBC6FEBC5, 150)
    @I32 sceKernelReferSemaStatus(@I32 id: number, @PTR info: Stream | null) {
        return this.semaphores.refer(id, info);
    }

    @nativeFunction(0x3F53E640, 150)
    @I32 sceKernelSignalSema(@THREAD thread: Thread, @I32 id: number, @I32 count: number) {
        thread.manager.clock.advance(1000);
        return thread.rescheduleAfterWake(this.semaphores.signal(id, count, thread.priority));
    }

    @nativeFunction(0x58B1F937, 150)
    @I32 sceKernelPollSema(@I32 id: number, @I32 count: number) {
        return this.semaphores.poll(id, count);
    }
}
