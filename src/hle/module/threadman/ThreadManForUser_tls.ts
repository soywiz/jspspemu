import type {CpuState} from "../../../core/cpu/cpu_core";
import {EmulatorContext} from "../../../emu/context";
import {Stream} from "../../../global/stream";
import {KernelTlsManager} from "../../manager/kernelTls";
import {Thread} from "../../manager/thread";
import {CPUSTATE, I32, nativeFunction, PTR, STRING, THREAD, U32} from "../../utils";

export class ThreadManForUser {
    constructor(private context: EmulatorContext) { }

    private get tls() { return this.context.threadManager.tlsPools; }
    private get kernelTls() {
        const {threadManager, memory, memoryManager, interop} = this.context;
        return threadManager.kernelTls ??= new KernelTlsManager(memory, memoryManager, interop);
    }

    @nativeFunction(0x04E72261, 150)
    @I32 sceKernelAllocateKTLS(@CPUSTATE state: CpuState, @I32 size: number, @U32 callback: number, @U32 argument: number) {
        return this.kernelTls.allocate(size, callback, argument, state.GP);
    }

    @nativeFunction(0xD198B811, 150)
    @I32 sceKernelFreeKTLS(@I32 id: number) { return this.kernelTls.free(id); }

    @nativeFunction(0xA249EAAE, 150)
    @U32 sceKernelGetKTLS(@THREAD thread: Thread, @I32 id: number) { return this.kernelTls.address(id, thread, true); }

    @nativeFunction(0x3AD875C3, 150)
    @U32 sceKernelGetThreadKTLS(@THREAD caller: Thread, @I32 id: number, @I32 threadId: number, @I32 mode: number) {
        if (mode !== 0 && mode !== 1) return 0;
        const thread = threadId === 0 ? caller : caller.manager.threadUids.get(threadId);
        return thread ? this.kernelTls.address(id, thread, mode === 1) : 0;
    }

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
