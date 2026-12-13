import {EmulatorContext} from "../../../emu/context";
import {Stream} from "../../../global/stream";
import {Thread} from "../../manager/thread";
import {I32, nativeFunction, PTR, STRING, THREAD, U32} from "../../utils";

export class ThreadManForUser {
    constructor(private context: EmulatorContext) { }

    private get tls() { return this.context.threadManager.tlsPools; }

    @nativeFunction(0x8DAFF657, 150)
    @I32 sceKernelCreateTlspl(@STRING name: string | null, @U32 partition: number, @U32 attributes: number,
                             @U32 size: number, @U32 count: number, @PTR options: Stream | null, @THREAD thread: Thread) {
        return this.tls.create(name, partition, attributes, size, count, options, thread);
    }

    @nativeFunction(0x32BF938E, 150)
    @I32 sceKernelDeleteTlspl(@THREAD thread: Thread, @I32 id: number) {
        return this.tls.delete(thread, id);
    }

    @nativeFunction(0x65F54FFB, 150)
    @I32 _sceKernelAllocateTlspl(@THREAD thread: Thread, @I32 id: number, @U32 output: number, @U32 timeout: number) {
        return this.tls.allocate(thread, id, output, timeout);
    }

    @nativeFunction(0x4A719FB2, 150)
    @I32 sceKernelFreeTlspl(@THREAD thread: Thread, @I32 id: number) {
        return this.tls.free(thread, id);
    }

    @nativeFunction(0x721067F3, 150)
    @I32 sceKernelReferTlsplStatus(@I32 id: number, @PTR output: Stream | null) {
        return this.tls.refer(id, output);
    }
}
