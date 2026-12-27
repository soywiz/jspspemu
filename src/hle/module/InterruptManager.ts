import {EmulatorContext} from "../../emu/context";
import {InterruptHandler, PspInterrupts} from "../../core/interrupt";
import {CpuState} from "../../core/cpu/cpu_core";
import {CPUSTATE, I32, nativeFunction, THREAD, U32, VOID} from "../utils";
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

    private checkAccess(interrupt: PspInterrupts, index: number, registering: boolean, kernel: boolean) {
        if (interrupt >= PspInterrupts.PSP_NUMBER_INTERRUPTS) return Errors.ERROR_KERNEL_ILLEGAL_INTRCODE;
        const vblank = interrupt === PspInterrupts.PSP_VBLANK_INT;
        const kernelOnly = KERNEL_SUB_INTERRUPTS.has(interrupt);
        if (INTERRUPTS_WITHOUT_SUBS.has(interrupt)) return Errors.ERROR_KERNEL_ILLEGAL_INTRCODE;
        if (!vblank && interrupt !== PspInterrupts.PSP_GE_INT && !kernelOnly) return Errors.ERROR_KERNEL_NOTFOUND_HANDLER;
        if (index >= SUB_INTERRUPT_COUNT) return Errors.ERROR_KERNEL_ILLEGAL_INTRCODE;
        if (registering && vblank && ((index >= 18 && index <= 20) || (index >= 24 && index <= 26))) {
            return Errors.ERROR_KERNEL_FOUND_HANDLER;
        }
        if (kernel) return 0;
        if (kernelOnly || (vblank && index >= 16)) {
            return registering ? Errors.ERROR_KERNEL_ILLEGAL_INTRCODE : Errors.ERROR_KERNEL_NOTFOUND_HANDLER;
        }
        return 0;
    }

    @nativeFunction(0xCA04A2B9, 150)
    @U32 sceKernelRegisterSubIntrHandler(@THREAD thread: Thread, @U32 interrupt: PspInterrupts,
                                        @U32 handlerIndex: number, @U32 callbackAddress: number, @U32 callbackArgument: number) {
        return this.registerSubHandler(thread, interrupt, handlerIndex, callbackAddress, callbackArgument, false);
    }

    registerSubHandler(thread: Thread, interrupt: PspInterrupts, handlerIndex: number, address: number, argument: number, kernel: boolean) {
        const error = this.checkAccess(interrupt, handlerIndex, true, kernel);
        if (error) return error;
        const handler = this.context.interruptManager.get(interrupt).get(handlerIndex);
        if (handler.address) return Errors.ERROR_KERNEL_FOUND_HANDLER;
        handler.address = address;
        handler.argument = argument;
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
        return this.releaseSubHandler(interrupt, handlerIndex, false);
    }

    releaseSubHandler(interrupt: PspInterrupts, handlerIndex: number, kernel: boolean) {
        const error = this.checkAccess(interrupt, handlerIndex, false, kernel);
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

    private get subInterrupts() {
        return this.context.moduleManager.getByName('InterruptManager').getInstance(InterruptManager)!;
    }

    @nativeFunction(0x092968F4, 150)
    @U32 sceKernelCpuSuspendIntr() { return this.cpuInterrupts.sceKernelCpuSuspendIntr(); }

    @nativeFunction(0x5F10D406, 150)
    @nativeFunction(0x3B84732D, 150)
    @U32 sceKernelCpuResumeIntr(@U32 flags: number, @CPUSTATE state: CpuState) {
        return this.cpuInterrupts.sceKernelCpuResumeIntr(flags, state);
    }

    @nativeFunction(0x02314986, 150)
    @VOID sceKernelCpuEnableIntr(@CPUSTATE state: CpuState) {
        this.cpuInterrupts.sceKernelCpuResumeIntr(1, state);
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

    @nativeFunction(0xCA04A2B9, 150)
    @nativeFunction(0xFFA8B183, 660)
    @U32 sceKernelRegisterSubIntrHandler(@THREAD thread: Thread, @U32 interrupt: PspInterrupts,
        @U32 index: number, @U32 address: number, @U32 argument: number) {
        return this.subInterrupts.registerSubHandler(thread, interrupt, index, address, argument, true);
    }

    @nativeFunction(0xD61E6961, 150)
    @U32 sceKernelReleaseSubIntrHandler(@U32 interrupt: PspInterrupts, @U32 index: number) {
        return this.subInterrupts.releaseSubHandler(interrupt, index, true);
    }

    @nativeFunction(0xFB8E22EC, 150)
    @U32 sceKernelEnableSubIntr(@U32 interrupt: PspInterrupts, @U32 index: number) {
        return this.subInterrupts.sceKernelEnableSubIntr(interrupt, index);
    }

    @nativeFunction(0x8A389411, 150)
    @nativeFunction(0x4023E1A7, 660)
    @U32 sceKernelDisableSubIntr(@U32 interrupt: PspInterrupts, @U32 index: number) {
        return this.subInterrupts.sceKernelDisableSubIntr(interrupt, index);
    }

    @nativeFunction(0x8B61808B, 150)
    @nativeFunction(0xF153B371, 660)
    @I32 sceKernelQuerySystemCall(@CPUSTATE state: CpuState, @U32 address: number) {
        const memory = this.context.memory;
        if (!address || (address & 3) || !memory.isValidRange(address, 8)) return -1;
        if (memory.fetchInstruction(address) !== 0x03e00008) return -1; // jr $ra
        const instruction = memory.fetchInstruction(address + 4);
        if ((instruction & 0xfc00003f) !== 0x0c) return -1;
        const syscall = (instruction >>> 6) & 0xfffff;
        return state.syscallManager.getNativeFunction(syscall) ? syscall : -1;
    }

    @nativeFunction(0xA0F88036, 660)
    @U32 sceKernelGetSyscallRA(@CPUSTATE state: CpuState) { return state.RA; }

    @nativeFunction(0xCDC86B64, 150)
    @nativeFunction(0x0C5F7AE3, 660)
    @I32 sceKernelCallSubIntrHandler(@CPUSTATE state: CpuState, @U32 interrupt: PspInterrupts,
        @U32 index: number, @U32 firstArgument: number, @U32 thirdArgument: number) {
        const handler = this.context.interruptManager.interruptHandlers[interrupt]?.handlers[index];
        if (!handler?.address) return Errors.ERROR_KERNEL_NOTFOUND_HANDLER;
        return this.context.interop.execute(state, handler.address, [firstArgument, handler.argument, thirdArgument], handler.cpuState?.GP);
    }
}
