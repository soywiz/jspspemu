import {AcceptCallbacks} from "../../../global/utils";
import {Stream} from "../../../global/stream";
import {EmulatorContext} from "../../../emu/context";
import {I32, nativeFunction, PTR, STRING, THREAD, U32} from "../../utils";
import {Thread} from "../../manager/thread";

export class ThreadManForUser {
    constructor(private context: EmulatorContext) { }

    private get eventFlags() { return this.context.threadManager.eventFlags; }

    @nativeFunction(0x55C20A00, 150)
    @I32 sceKernelCreateEventFlag(@STRING name: string | null, @U32 attributes: number, @U32 pattern: number) {
        return this.eventFlags.create(name, attributes, pattern);
    }

    @nativeFunction(0x1FB15A32, 150)
    @I32 sceKernelSetEventFlag(@THREAD thread: Thread, @I32 id: number, @U32 bits: number) {
        return thread.rescheduleAfterWake(this.eventFlags.set(id, bits, thread.priority));
    }

    @nativeFunction(0x402FCF22, 150)
    @I32 sceKernelWaitEventFlag(@THREAD thread: Thread, @I32 id: number, @U32 bits: number, @U32 mode: number,
                               @PTR output: Stream | null, @PTR timeout: Stream | null) {
        return this.eventFlags.wait(thread, id, bits, mode, output, timeout, AcceptCallbacks.NO);
    }

    @nativeFunction(0x328C546A, 150)
    @I32 sceKernelWaitEventFlagCB(@THREAD thread: Thread, @I32 id: number, @U32 bits: number, @U32 mode: number,
                                 @PTR output: Stream | null, @PTR timeout: Stream | null) {
        return this.eventFlags.wait(thread, id, bits, mode, output, timeout, AcceptCallbacks.YES,
            this.context.callbackManager.hasPendingFor(thread));
    }

    @nativeFunction(0x30FD48F0, 150)
    @I32 sceKernelPollEventFlag(@I32 id: number, @U32 bits: number, @U32 mode: number, @PTR output: Stream | null) {
        return this.eventFlags.poll(id, bits, mode, output);
    }

    @nativeFunction(0xEF9E4C70, 150)
    @I32 sceKernelDeleteEventFlag(@THREAD thread: Thread, @I32 id: number) {
        return thread.rescheduleAfterWake(this.eventFlags.delete(id, thread.priority));
    }

    @nativeFunction(0x812346E4, 150)
    @I32 sceKernelClearEventFlag(@I32 id: number, @U32 keepBits: number) {
        return this.eventFlags.clear(id, keepBits);
    }

    @nativeFunction(0xCD203292, 150)
    @I32 sceKernelCancelEventFlag(@THREAD thread: Thread, @I32 id: number, @U32 pattern: number, @PTR numWaiting: Stream | null) {
        return thread.rescheduleAfterWake(this.eventFlags.cancel(id, pattern, numWaiting, thread.priority));
    }

    @nativeFunction(0xA66B0120, 150)
    @I32 sceKernelReferEventFlagStatus(@I32 id: number, @PTR output: Stream | null) {
        return this.eventFlags.refer(id, output);
    }
}
