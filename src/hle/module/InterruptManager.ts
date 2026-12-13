import {EmulatorContext} from "../../emu/context";
import {PspInterrupts} from "../../core/interrupt";
import {I32, nativeFunction, THREAD, U32} from "../utils";
import {Thread} from "../manager/thread";
import {SceKernelErrors as Errors} from "../SceKernelErrors";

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
        this.context.interruptManager.get(interrupt).get(handlerIndex).enabled = true;
        return 0;
    }

    @nativeFunction(0x8A389411, 150)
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
