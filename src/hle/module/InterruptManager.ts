import {EmulatorContext} from "../../emu/context";
import {InterruptHandler, PspInterrupts} from "../../core/interrupt";
import {CpuState} from "../../core/cpu/cpu_core";
import {CPUSTATE, I32, nativeFunction, THREAD, U32} from "../utils";
import {Thread} from "../manager/thread";
import {SceKernelErrors as Errors} from "../SceKernelErrors";
import {Kernel_Library} from "./Kernel_Library";

const SUB_INTERRUPT_COUNT = 32;
const KERNEL_SUB_INTERRUPTS = new Set<number>([4, 6, 21]);
// Drivers with a handler for the main interrupt and no sub-interrupt slots.
const INTERRUPTS_WITHOUT_SUBS = new Set<number>([
    7, 10, 12, 15, 16, 17, 18, 19, 20, 22, 23, 24, 26, 31, 36, 50, 56, 57, 58, 59, 60, 61, 65,
]);

export class InterruptManager {
    constructor(private context: EmulatorContext) { }

    private checkAccess(interrupt: PspInterrupts, index: number, registering: boolean) {
        if (interrupt >= PspInterrupts.PSP_NUMBER_INTERRUPTS) return Errors.ERROR_KERNEL_ILLEGAL_INTRCODE;
        const vblank = interrupt === PspInterrupts.PSP_VBLANK_INT;
        const kernelOnly = KERNEL_SUB_INTERRUPTS.has(interrupt);
        if (INTERRUPTS_WITHOUT_SUBS.has(interrupt)) return Errors.ERROR_KERNEL_ILLEGAL_INTRCODE;
        if (!vblank && interrupt !== PspInterrupts.PSP_GE_INT && !kernelOnly) return Errors.ERROR_KERNEL_NOTFOUND_HANDLER;
        if (index >= SUB_INTERRUPT_COUNT) return Errors.ERROR_KERNEL_ILLEGAL_INTRCODE;
        if (kernelOnly || (vblank && index >= 16)) {
            if (!registering) return Errors.ERROR_KERNEL_NOTFOUND_HANDLER;
            if (vblank && ((index >= 18 && index <= 20) || (index >= 24 && index <= 26))) {
                return Errors.ERROR_KERNEL_FOUND_HANDLER;
            }
            return Errors.ERROR_KERNEL_ILLEGAL_INTRCODE;
        }
        return 0;
    }

    @nativeFunction(0xCA04A2B9, 150)
    @U32 sceKernelRegisterSubIntrHandler(@THREAD thread: Thread, @U32 interrupt: PspInterrupts,
                                        @U32 handlerIndex: number, @U32 callbackAddress: number, @U32 callbackArgument: number) {
        const error = this.checkAccess(interrupt, handlerIndex, true);
        if (error) return error;
        const handler = this.context.interruptManager.get(interrupt).get(handlerIndex);
        if (handler.address) return Errors.ERROR_KERNEL_FOUND_HANDLER;
        handler.address = callbackAddress;
        handler.argument = callbackArgument;
        handler.cpuState = thread.state;
        return 0;
    }

    @nativeFunction(0xFB8E22EC, 150)
    @U32 sceKernelEnableSubIntr(@U32 interrupt: PspInterrupts, @U32 handlerIndex: number) {
        if (interrupt >= PspInterrupts.PSP_NUMBER_INTERRUPTS || handlerIndex >= SUB_INTERRUPT_COUNT) {
            return Errors.ERROR_KERNEL_ILLEGAL_INTRCODE;
        }
        this.context.interruptManager.enableSubInterrupt(interrupt, handlerIndex);
        return 0;
    }

    @nativeFunction(0x8A389411, 150)
    @nativeFunction(0x4023E1A7, 660)
    @I32 sceKernelDisableSubIntr(@U32 interrupt: PspInterrupts, @U32 handlerIndex: number) {
        if (interrupt >= PspInterrupts.PSP_NUMBER_INTERRUPTS || handlerIndex >= SUB_INTERRUPT_COUNT) {
            return Errors.ERROR_KERNEL_ILLEGAL_INTRCODE;
        }
        const handlers = this.context.interruptManager.get(interrupt);
        if (handlers.has(handlerIndex)) handlers.get(handlerIndex).enabled = false;
        return 0;
    }

    @nativeFunction(0xD61E6961, 150)
    @U32 sceKernelReleaseSubIntrHandler(@U32 interrupt: PspInterrupts, @U32 handlerIndex: number) {
        const error = this.checkAccess(interrupt, handlerIndex, false);
        if (error) return error;
        const handlers = this.context.interruptManager.get(interrupt);
        if (!handlers.has(handlerIndex) || !handlers.get(handlerIndex).address) return Errors.ERROR_KERNEL_NOTFOUND_HANDLER;
        handlers.remove(handlerIndex);
        return 0;
    }
}

export class InterruptManagerForKernel {
    private cpuInterrupts: Kernel_Library;

    constructor(private context: EmulatorContext) {
        this.cpuInterrupts = new Kernel_Library(context);
    }

    @nativeFunction(0x092968F4, 150)
    @U32 sceKernelCpuSuspendIntr() { return this.cpuInterrupts.sceKernelCpuSuspendIntr(); }

    @nativeFunction(0x5F10D406, 150)
    @nativeFunction(0x3B84732D, 150)
    @U32 sceKernelCpuResumeIntr(@U32 flags: number, @CPUSTATE state: CpuState) {
        return this.cpuInterrupts.sceKernelCpuResumeIntr(flags, state);
    }

    @nativeFunction(0x58DD8978, 150)
    @I32 sceKernelRegisterIntrHandler(@THREAD thread: Thread, @U32 interrupt: PspInterrupts,
        @U32 flags: number, @U32 address: number, @U32 argument: number, @U32 options: number) {
        if (interrupt > PspInterrupts.PSP_NUMBER_INTERRUPTS || !address) return Errors.ERROR_KERNEL_ILLEGAL_INTRCODE;
        const line = this.context.interruptManager.get(interrupt);
        if (line.primary) return Errors.ERROR_KERNEL_FOUND_HANDLER;
        const handler = new InterruptHandler(interrupt, interrupt, true);
        handler.address = address;
        handler.argument = argument;
        handler.cpuState = thread.state;
        line.primary = handler;
        return 0;
    }

    @nativeFunction(0xF987B1F0, 150)
    @I32 sceKernelReleaseIntrHandler(@U32 interrupt: PspInterrupts) {
        if (interrupt > PspInterrupts.PSP_NUMBER_INTERRUPTS) return Errors.ERROR_KERNEL_ILLEGAL_INTRCODE;
        const line = this.context.interruptManager.get(interrupt);
        if (!line.primary) return Errors.ERROR_KERNEL_NOTFOUND_HANDLER;
        line.primary.enabled = false;
        line.primary = undefined;
        return 0;
    }

    @nativeFunction(0x4D6E7305, 150)
    @I32 sceKernelEnableIntr(@U32 interrupt: PspInterrupts) { return this.setEnabled(interrupt, true); }

    @nativeFunction(0xD774BA45, 150)
    @I32 sceKernelDisableIntr(@U32 interrupt: PspInterrupts) { return this.setEnabled(interrupt, false); }

    private setEnabled(interrupt: PspInterrupts, enabled: boolean) {
        if (interrupt > PspInterrupts.PSP_NUMBER_INTERRUPTS) return Errors.ERROR_KERNEL_ILLEGAL_INTRCODE;
        const handler = this.context.interruptManager.get(interrupt).primary;
        if (!handler) return Errors.ERROR_KERNEL_NOTFOUND_HANDLER;
        handler.enabled = enabled;
        return 0;
    }

    @nativeFunction(0xFE28C6D9, 150)
    @I32 sceKernelIsIntrContext(@CPUSTATE state: CpuState) { return Number(state.insideInterrupt); }
}
