import {Stream} from "../../../global/stream";
import {Struct, StructInt32, StructStructStringz, StructUInt32} from "../../../global/struct";
import {EmulatorContext} from "../../../emu/context";
import {SceKernelErrors} from "../../SceKernelErrors";
import {I32, nativeFunction, PTR, STRING, THREAD, U32} from "../../utils";
import {Callback} from "../../manager/callback";
import {Thread} from "../../manager/thread";

class CallbackInfo extends Struct {
    @StructInt32 size = 0;
    @StructStructStringz(32) name = '';
    @StructInt32 threadId = 0;
    @StructUInt32 entryPoint = 0;
    @StructUInt32 argument = 0;
    @StructUInt32 notifyCount = 0;
    @StructInt32 notifyArgument = 0;
}

export class ThreadManForUser {
    constructor(private context: EmulatorContext) { }

    private get callbacks() { return this.context.callbackManager; }

    @nativeFunction(0xE81CAF8F, 150)
    @I32 sceKernelCreateCallback(@THREAD thread: Thread, @STRING name: string | null, @U32 functionAddress: number, @U32 argument: number) {
        if (name === null) return SceKernelErrors.ERROR_ERROR;
        if (functionAddress & 0xf0000000) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR;
        return this.callbacks.register(new Callback(thread, name.slice(0, 31), functionAddress, argument));
    }

    @nativeFunction(0xEDBA5844, 150)
    @I32 sceKernelDeleteCallback(@I32 callbackId: number) {
        return this.callbacks.remove(callbackId);
    }

    @nativeFunction(0xBA4051D6, 150)
    @I32 sceKernelCancelCallback(@I32 callbackId: number) {
        return this.callbacks.cancel(callbackId);
    }

    @nativeFunction(0x2A3D44FF, 150)
    @I32 sceKernelGetCallbackCount(@I32 callbackId: number) {
        return this.callbacks.get(callbackId)?.count ?? SceKernelErrors.ERROR_KERNEL_NOT_FOUND_CALLBACK;
    }

    @nativeFunction(0x730ED8BC, 150)
    @I32 sceKernelReferCallbackStatus(@I32 callbackId: number, @PTR output: Stream | null) {
        const callback = this.callbacks.get(callbackId);
        if (!callback) return SceKernelErrors.ERROR_KERNEL_NOT_FOUND_CALLBACK;
        if (!output || output.available < CallbackInfo.struct.length || output.slice().readUInt32() === 0) return 0;
        const info = new CallbackInfo();
        info.size = CallbackInfo.struct.length;
        info.name = callback.name;
        info.threadId = callback.owner.id;
        info.entryPoint = callback.funcptr;
        info.argument = callback.argument;
        info.notifyCount = callback.count;
        info.notifyArgument = callback.notifyArgument;
        CallbackInfo.struct.write(output, info);
        return 0;
    }

    @nativeFunction(0x349D6D6C, 150)
    @I32 sceKernelCheckCallback(@THREAD thread: Thread) {
        // Polling for callbacks takes guest CPU time even when the queue is empty.
        thread.manager.clock.advance(230);
        if (thread.inCallback || thread.state.insideInterrupt) {
            return SceKernelErrors.ERROR_KERNEL_CANNOT_BE_CALLED_FROM_INTERRUPT;
        }
        this.callbacks.runPendingFromSyscall(thread, 1);
        return 0;
    }

    @nativeFunction(0xC11BA8C4, 150)
    @I32 sceKernelNotifyCallback(@THREAD current: Thread, @I32 callbackId: number, @I32 argument: number) {
        const result = this.callbacks.notify(callbackId, argument);
        if (result) return result;
        const owner = this.callbacks.get(callbackId)?.owner;
        if (owner && owner !== current && owner.priority < current.priority && owner.acceptingCallbacks &&
            current.manager.dispatchEnabled && current.state.IC && !current.state.insideInterrupt) {
            current.state.V0 = 0;
            current.state.throwEndCycles();
        }
        return 0;
    }
}
