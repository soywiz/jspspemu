import {EmulatorContext} from "../../../emu/context";
import {Stream} from "../../../global/stream";
import {AcceptCallbacks} from "../../../global/utils";
import {Thread} from "../../manager/thread";
import {I32, nativeFunction, PTR, STRING, THREAD, U32} from "../../utils";

export class ThreadManForUser {
    constructor(private context: EmulatorContext) { }

    private get pipes() { return this.context.threadManager.messagePipes; }

    @nativeFunction(0x7C0DC2A0, 150)
    @I32 sceKernelCreateMsgPipe(@STRING name: string | null, @I32 partition: number, @U32 attributes: number, @U32 size: number, @THREAD thread: Thread) {
        return this.pipes.create(name, partition, attributes, size, thread);
    }

    @nativeFunction(0xF0B7DA1C, 150)
    @I32 sceKernelDeleteMsgPipe(@THREAD thread: Thread, @I32 id: number) {
        return this.pipes.delete(thread, id);
    }

    @nativeFunction(0x876DBFAD, 150)
    @I32 sceKernelSendMsgPipe(@THREAD thread: Thread, @I32 id: number, @U32 source: number,
                            @I32 size: number, @U32 mode: number, @PTR output: Stream | null, @PTR timeout: Stream | null) {
        return this.pipes.transfer(thread, id, source, size, mode, output, true, timeout, AcceptCallbacks.NO);
    }

    @nativeFunction(0x7C41F2C2, 150)
    @I32 sceKernelSendMsgPipeCB(@THREAD thread: Thread, @I32 id: number, @U32 source: number,
                              @I32 size: number, @U32 mode: number, @PTR output: Stream | null, @PTR timeout: Stream | null) {
        return this.pipes.transfer(thread, id, source, size, mode, output, true, timeout, AcceptCallbacks.YES);
    }

    @nativeFunction(0x884C9F90, 150)
    @I32 sceKernelTrySendMsgPipe(@THREAD thread: Thread, @I32 id: number, @U32 source: number,
                               @I32 size: number, @U32 mode: number, @PTR output: Stream | null) {
        return this.pipes.transfer(thread, id, source, size, mode, output, true, null);
    }

    @nativeFunction(0x74829B76, 150)
    @I32 sceKernelReceiveMsgPipe(@THREAD thread: Thread, @I32 id: number, @U32 destination: number,
                               @I32 size: number, @U32 mode: number, @PTR output: Stream | null, @PTR timeout: Stream | null) {
        return this.pipes.transfer(thread, id, destination, size, mode, output, false, timeout, AcceptCallbacks.NO);
    }

    @nativeFunction(0xFBFA697D, 150)
    @I32 sceKernelReceiveMsgPipeCB(@THREAD thread: Thread, @I32 id: number, @U32 destination: number,
                                 @I32 size: number, @U32 mode: number, @PTR output: Stream | null, @PTR timeout: Stream | null) {
        return this.pipes.transfer(thread, id, destination, size, mode, output, false, timeout, AcceptCallbacks.YES);
    }

    @nativeFunction(0xDF52098F, 150)
    @I32 sceKernelTryReceiveMsgPipe(@THREAD thread: Thread, @I32 id: number, @U32 destination: number,
                                  @I32 size: number, @U32 mode: number, @PTR output: Stream | null) {
        return this.pipes.transfer(thread, id, destination, size, mode, output, false, null);
    }

    @nativeFunction(0x349B864D, 150)
    @I32 sceKernelCancelMsgPipe(@THREAD thread: Thread, @I32 id: number, @PTR senders: Stream | null, @PTR receivers: Stream | null) {
        return this.pipes.cancel(thread, id, senders, receivers);
    }

    @nativeFunction(0x33BE4024, 150)
    @I32 sceKernelReferMsgPipeStatus(@I32 id: number, @PTR output: Stream | null) {
        return this.pipes.refer(id, output);
    }
}
