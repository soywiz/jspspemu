import {CpuState} from "../../core/cpu/cpu_core";
import {Memory} from "../../core/memory";
import {EmulatorContext} from "../../emu/context";
import {SceKernelErrors} from "../SceKernelErrors";
import {CPUSTATE, I32, nativeFunction, U32} from "../utils";

const HANDLER_SIZE = 64;
const TYPE_MASK = 8;
const CALLBACK = 12;
const GP = 16;
const BUSY = 20;
const NEXT = 24;
const MAX_HANDLERS = 0x10000;

export class sceSysEventForKernel {
    private first = 0;

    constructor(private context: EmulatorContext) {}

    private isValidHandler(address: number) {
        return (address & 3) === 0 && this.context.memory.isValidRange(address, HANDLER_SIZE);
    }

    private *handlers() {
        const memory = this.context.memory;
        const seen = new Set<number>();
        for (let address = this.first; this.isValidHandler(address); address = memory.lwu(address + NEXT)) {
            const physical = address & Memory.MASK;
            if (seen.has(physical) || seen.size === MAX_HANDLERS) break;
            seen.add(physical);
            yield address;
        }
    }

    @nativeFunction(0x68D55505, 150)
    @U32 sceKernelReferSysEventHandler() {
        return this.first;
    }

    @nativeFunction(0xAEB300AE, 150)
    @I32 sceKernelIsRegisterSysEventHandler(@U32 handler: number) {
        for (const address of this.handlers()) {
            if ((address & Memory.MASK) === (handler & Memory.MASK)) return 1;
        }
        return 0;
    }

    @nativeFunction(0xCD9E4BB5, 150)
    @I32 sceKernelRegisterSysEventHandler(@CPUSTATE state: CpuState, @U32 handler: number) {
        if (!this.isValidHandler(handler)) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR;
        if (this.sceKernelIsRegisterSysEventHandler(handler)) return SceKernelErrors.ERROR_KERNEL_FOUND_HANDLER;
        const memory = this.context.memory;
        memory.sw(handler + GP, state.GP);
        memory.sb(handler + BUSY, 0);
        memory.sw(handler + NEXT, this.first);
        this.first = handler;
        return 0;
    }

    @nativeFunction(0xD7D3FDCD, 150)
    @I32 sceKernelUnregisterSysEventHandler(@U32 handler: number) {
        if (!this.isValidHandler(handler)) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR;
        const memory = this.context.memory;
        if (memory.lbu(handler + BUSY)) return -1;
        let previous = 0;
        for (const address of this.handlers()) {
            if ((address & Memory.MASK) === (handler & Memory.MASK)) {
                const next = memory.lwu(address + NEXT);
                if (previous) memory.sw(previous + NEXT, next);
                else this.first = next;
                return 0;
            }
            previous = address;
        }
        return SceKernelErrors.ERROR_KERNEL_NOTFOUND_HANDLER;
    }

    @nativeFunction(0x36331294, 150)
    @I32 sceKernelSysEventDispatch(@CPUSTATE state: CpuState, @U32 mask: number, @I32 event: number,
        @U32 name: number, @U32 parameter: number, @U32 result: number, @I32 stopOnError: number, @U32 stoppedAt: number) {
        const memory = this.context.memory;
        if (stoppedAt && ((stoppedAt & 3) !== 0 || !memory.isValidRange(stoppedAt, 4))) {
            return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR;
        }
        for (const address of this.handlers()) {
            if (!(memory.lwu(address + TYPE_MASK) & mask) || memory.lbu(address + BUSY)) continue;
            const callback = memory.lwu(address + CALLBACK);
            if ((callback & 3) !== 0 || !memory.isValidRange(callback, 4)) continue;
            memory.sb(address + BUSY, 1);
            try {
                const status = this.context.interop.execute(state, callback, [event, name, parameter, result], memory.lwu(address + GP));
                if ((status | 0) < 0 && stopOnError) {
                    if (stoppedAt) memory.sw(stoppedAt, address);
                    return status;
                }
            } finally {
                memory.sb(address + BUSY, 0);
            }
        }
        return 0;
    }
}
