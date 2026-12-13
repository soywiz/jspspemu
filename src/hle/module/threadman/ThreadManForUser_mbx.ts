import {EmulatorContext} from "../../../emu/context";
import {Stream} from "../../../global/stream";
import {AcceptCallbacks} from "../../../global/utils";
import {SceKernelErrors as Errors} from "../../SceKernelErrors";
import {Thread} from "../../manager/thread";
import {I32, nativeFunction, PTR, STRING, THREAD, U32} from "../../utils";

export class ThreadManForUser {
    constructor(private context: EmulatorContext) { }

    private get mailboxes() { return this.context.threadManager.mailboxes; }

    @nativeFunction(0x8125221D, 150)
    @I32 sceKernelCreateMbx(@STRING name: string | null, @U32 attributes: number) {
        return this.mailboxes.create(name, attributes);
    }

    @nativeFunction(0x86255ADA, 150)
    @I32 sceKernelDeleteMbx(@THREAD thread: Thread, @I32 id: number) {
        return thread.rescheduleAfterWake(this.mailboxes.delete(id, thread.priority));
    }

    @nativeFunction(0xE9B3061E, 150)
    @I32 sceKernelSendMbx(@THREAD thread: Thread, @I32 id: number, @U32 packet: number) {
        return thread.rescheduleAfterWake(this.mailboxes.send(id, packet, thread.priority));
    }

    @nativeFunction(0x0D81716A, 150)
    @I32 sceKernelPollMbx(@I32 id: number, @PTR output: Stream | null) {
        return this.mailboxes.poll(id, output);
    }

    private receive(thread: Thread, id: number, output: Stream | null, timeout: Stream | null, callbacks: AcceptCallbacks) {
        if (thread.state.insideInterrupt) return Errors.ERROR_KERNEL_CANNOT_BE_CALLED_FROM_INTERRUPT;
        if (!thread.manager.dispatchEnabled || !this.context.interruptManager.enabled) {
            return Errors.ERROR_KERNEL_WAIT_CAN_NOT_WAIT;
        }
        const result = this.mailboxes.receive(thread, id, output, timeout, callbacks);
        if (result === 0 && callbacks === AcceptCallbacks.YES) this.context.callbackManager.runPendingFromSyscall(thread, 0);
        return result;
    }

    @nativeFunction(0x18260574, 150)
    @I32 sceKernelReceiveMbx(@THREAD thread: Thread, @I32 id: number, @PTR output: Stream | null, @PTR timeout: Stream | null) {
        return this.receive(thread, id, output, timeout, AcceptCallbacks.NO);
    }

    @nativeFunction(0xF3986382, 150)
    @I32 sceKernelReceiveMbxCB(@THREAD thread: Thread, @I32 id: number, @PTR output: Stream | null, @PTR timeout: Stream | null) {
        return this.receive(thread, id, output, timeout, AcceptCallbacks.YES);
    }

    @nativeFunction(0x87D4DD36, 150)
    @I32 sceKernelCancelReceiveMbx(@THREAD thread: Thread, @I32 id: number, @PTR output: Stream | null) {
        return thread.rescheduleAfterWake(this.mailboxes.cancel(id, output, thread.priority));
    }

    @nativeFunction(0xA8E8C846, 150)
    @I32 sceKernelReferMbxStatus(@I32 id: number, @PTR output: Stream | null) {
        return this.mailboxes.refer(id, output);
    }
}
