import {EmulatorContext} from "../../emu/context";
import {InterruptHandler, PspInterrupts, USER_INTERRUPT_STACK_SIZE} from "../../core/interrupt";
import {CpuState} from "../../core/cpu/cpu_core";
import {CPUSTATE, I32, I64, nativeFunction, PTR, THREAD, U32, VOID} from "../utils";
import type {Stream} from "../../global/stream";
import {Thread} from "../manager/thread";
import {SceKernelErrors as Errors} from "../SceKernelErrors";
import {Kernel_Library} from "./Kernel_Library";
import {Integer64} from "../../global/int64";

const SUB_INTERRUPT_COUNT = 32;
const SUB_INTERRUPT_CALLBACKS_SIZE = 44;
const SUB_INTERRUPT_SUSPEND_OFFSET = 32;
const SUB_INTERRUPT_RESUME_OFFSET = 36;
const HANDLER_INFO_SIZE = 56;
const CLEARED_LOG_MIN = Integer64.fromInt(-1);
const KERNEL_SUB_INTERRUPTS = new Set<number>([4, 6, 21]);
// Drivers with a handler for the main interrupt and no sub-interrupt slots.
const INTERRUPTS_WITHOUT_SUBS = new Set<number>([
    7, 10, 12, 15, 16, 17, 18, 19, 20, 22, 23, 24, 26, 31, 36, 50, 56, 57, 58, 59, 60, 61, 65,
]);

export class InterruptManager {
    constructor(private context: EmulatorContext) { }

    @nativeFunction(0xD2E8363F, 150)
    @I32 QueryIntrHandlerInfo() { return Errors.ERROR_ERROR; }

    @nativeFunction(0xEEE43F47, 150)
    @I32 sceKernelRegisterUserSpaceIntrStack(@U32 address: number, @U32 size: number, @U32 word: number) {
        if (size !== USER_INTERRUPT_STACK_SIZE) return Errors.ERROR_INVALID_SIZE;
        const {interruptManager, memory} = this.context;
        if (interruptManager.userInterruptStack) return Errors.ERROR_KERNEL_STACK_ALREADY_SET;
        if ((address | 0) <= 0 || (word | 0) < 0 || ((address | word) & 3) ||
            !memory.isValidRange(address, size) || (word !== 0 && !memory.isValidRange(word, 4))) {
            return Errors.ERROR_KERNEL_INVALID_STACK_ADDRESS;
        }
        interruptManager.userInterruptStack = {top: address + size, word};
        return 0;
    }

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
        const line = this.context.interruptManager.get(interrupt);
        const handler = line.get(handlerIndex);
        if (handler.address) return Errors.ERROR_KERNEL_FOUND_HANDLER;
        this.setHandlerTarget(handler, thread, address, argument);
        handler.logging = line.logging;
        return 0;
    }

    setHandlerTarget(handler: InterruptHandler, thread: Thread, address: number, argument: number) {
        handler.address = address;
        handler.argument = argument;
        handler.cpuState = thread.state;
        handler.registrationGp = this.moduleGp(address, thread.state.GP);
    }

    private moduleGp(address: number, fallback: number) {
        const modules = this.context.moduleManager;
        const id = modules.findGuestModuleIdBySegment(address);
        return id === undefined ? fallback : modules.getGuestModule(id)!.moduleInfo.gp;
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

    @nativeFunction(0x5CB5A78B, 150)
    @I32 sceKernelSuspendSubIntr(@CPUSTATE state: CpuState, @U32 interrupt: PspInterrupts, @U32 index: number, @U32 output: number) {
        return this.setSubInterruptState(state, interrupt, index, output, 'suspend');
    }

    @nativeFunction(0x7860E0DC, 150)
    @I32 sceKernelResumeSubIntr(@CPUSTATE state: CpuState, @U32 interrupt: PspInterrupts, @U32 index: number, @U32 flags: number) {
        return this.setSubInterruptState(state, interrupt, index, flags, 'resume');
    }

    setSubInterruptState(state: CpuState, interrupt: PspInterrupts, index: number, argument: number,
                         operation: 'suspend' | 'resume', kernel = false) {
        if (interrupt > PspInterrupts.PSP_NUMBER_INTERRUPTS) return Errors.ERROR_KERNEL_ILLEGAL_INTRCODE;
        const {interruptManager, memory} = this.context;
        const userMode = !kernel && !state.thread?.isKernelMode;
        const suspend = operation === 'suspend';
        if (suspend && argument && ((argument & 3) || (userMode && (argument | 0) < 0) || !memory.isValidRange(argument, 4))) {
            return Errors.ERROR_KERNEL_ILLEGAL_ADDR;
        }
        const line = interruptManager.interruptHandlers[interrupt];
        const primary = line?.primary;
        const vblank = interrupt === PspInterrupts.PSP_VBLANK_INT;
        const kernelOnly = KERNEL_SUB_INTERRUPTS.has(interrupt);
        const builtIn = vblank || kernelOnly || interrupt === PspInterrupts.PSP_GE_INT;
        const slots = primary?.subInterruptCount ?? (builtIn ? SUB_INTERRUPT_COUNT : 0);
        if (index >= slots || (userMode && (primary || kernelOnly || (vblank && index >= 16)))) {
            return Errors.ERROR_KERNEL_ILLEGAL_INTRCODE;
        }

        if (primary) {
            const table = primary.subInterruptCallbacks ?? 0;
            if (table && ((table & 3) || !memory.isValidRange(table, SUB_INTERRUPT_CALLBACKS_SIZE))) return Errors.ERROR_KERNEL_ILLEGAL_ADDR;
            const offset = suspend ? SUB_INTERRUPT_SUSPEND_OFFSET : SUB_INTERRUPT_RESUME_OFFSET;
            const callback = table ? memory.lwu(table + offset) : 0;
            if (!callback) {
                if (suspend && argument) memory.sw(argument, 0);
                return Errors.ERROR_KERNEL_NOTFOUND_HANDLER;
            }
            if ((callback & 3) || !memory.isValidRange(callback, 4)) return Errors.ERROR_KERNEL_ILLEGAL_ADDR;
            const previous = interruptManager.suspend();
            try {
                const gp = this.moduleGp(callback, primary.registrationGp ?? state.GP);
                return interruptManager.callGuestHandler(state, callback, [interrupt, index, argument], gp);
            } finally {
                interruptManager.resume(previous);
            }
        }

        const handler = line?.handlers[index];
        if (suspend && argument) memory.sw(argument, Number(!!handler?.enabled));
        if (!suspend && argument) interruptManager.enableSubInterrupt(interrupt, index);
        else if (handler) handler.enabled = false;
        return 0;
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

    @nativeFunction(0x30C08374, 150)
    @U32 sceKernelGetCpuClockCounter() { return this.context.threadManager.clock.readCpuCount(); }

    @nativeFunction(0x35634A64, 150)
    @nativeFunction(0xF9E06DF1, 660)
    @I64 sceKernelGetCpuClockCounterWide() { return this.context.threadManager.clock.readCpuCountWide(); }

    @nativeFunction(0xE6FB16E3, 660)
    @U32 _sceKernelGetCpuClockCounterLow() { return this.context.threadManager.clock.readSampledCpuCount(); }

    @nativeFunction(0x05E9D6C4, 150)
    @nativeFunction(0xA6978B70, 660)
    @VOID registerIntrProfiler(@CPUSTATE state: CpuState, @U32 before: number, @U32 after: number) {
        this.context.interruptManager.profiler = {before, after, gp: state.GP};
    }

    @nativeFunction(0x8DC2BAEF, 150)
    @nativeFunction(0x1373F20E, 660)
    @VOID unregisterIntrProfiler() { this.context.interruptManager.profiler = undefined; }

    @nativeFunction(0x7A05D976, 280)
    @nativeFunction(0xDBD52A5D, 660)
    @VOID RegisterSubIntrruptMonitor(@CPUSTATE state: CpuState, @U32 before: number, @U32 after: number) {
        this.context.interruptManager.subInterruptMonitor = before || after ? {before, after, gp: state.GP} : undefined;
    }

    @nativeFunction(0x7EF7500F, 280)
    @nativeFunction(0x19596CD3, 660)
    @VOID ReleaseSubIntrruptMonitor() { this.context.interruptManager.subInterruptMonitor = undefined; }

    @nativeFunction(0x0B907DBC, 150)
    @nativeFunction(0x6FCBA912, 660)
    @I32 setDefaultIntrLogging(@I32 enabled: number) {
        this.context.interruptManager.defaultLogging = enabled !== 0;
        return 0;
    }

    @nativeFunction(0x43A7BBDC, 150)
    @nativeFunction(0xAB1FC793, 660)
    @I32 sceKernelSetIntrLogging(@U32 interrupt: PspInterrupts, @I32 enabled: number) {
        if (interrupt > PspInterrupts.PSP_NUMBER_INTERRUPTS) return Errors.ERROR_KERNEL_ILLEGAL_INTRCODE;
        this.context.interruptManager.get(interrupt).logging = enabled !== 0;
        return 0;
    }

    @nativeFunction(0x07E138EE, 150)
    @nativeFunction(0xA4C1C627, 660)
    @I32 sceKernelClearIntrLogging(@U32 interrupt: PspInterrupts) {
        if (interrupt > PspInterrupts.PSP_NUMBER_INTERRUPTS) return Errors.ERROR_KERNEL_ILLEGAL_INTRCODE;
        this.context.interruptManager.get(interrupt).log = undefined;
        return 0;
    }

    @nativeFunction(0x58DD8978, 150)
    @I32 sceKernelRegisterIntrHandler(@THREAD thread: Thread, @U32 interrupt: PspInterrupts,
        @U32 flags: number, @U32 address: number, @U32 argument: number, @PTR options: Stream | null) {
        if (interrupt > PspInterrupts.PSP_NUMBER_INTERRUPTS || !address) return Errors.ERROR_KERNEL_ILLEGAL_INTRCODE;
        const line = this.context.interruptManager.get(interrupt);
        if (line.primary) return Errors.ERROR_KERNEL_FOUND_HANDLER;
        const handler = new InterruptHandler(interrupt, interrupt, true);
        this.subInterrupts.setHandlerTarget(handler, thread, address, argument);
        handler.encodedAddressFlags = flags ? 2 : 0;
        if (options && options.available >= 12 && options.clone().readUInt32() === 12) {
            const descriptor = options.sliceFrom(4);
            handler.subInterruptCount = descriptor.readUInt32() & 0xff;
            handler.subInterruptCallbacks = descriptor.readUInt32();
        } else handler.subInterruptCount = 0;
        line.logging = this.context.interruptManager.defaultLogging;
        line.subInterruptCalls = undefined;
        line.primary = handler;
        return 0;
    }

    @nativeFunction(0x68B5CA51, 660)
    @I32 sceKernelQueryIntrHandlerInfo(@I32 interrupt: PspInterrupts, @I32 index: number, @PTR info: Stream | null) {
        if (interrupt < 0 || interrupt > PspInterrupts.PSP_NUMBER_INTERRUPTS) return Errors.ERROR_KERNEL_ILLEGAL_INTRCODE;
        if (!info || (info.byteOffset & 3) || info.available < 4) return Errors.ERROR_KERNEL_ILLEGAL_ADDR;
        if (info.clone().readUInt32() !== HANDLER_INFO_SIZE) return Errors.ERROR_KERNEL_ILLEGAL_INTRPARAM;
        if (info.available < HANDLER_INFO_SIZE) return Errors.ERROR_KERNEL_ILLEGAL_ADDR;

        const line = this.context.interruptManager.interruptHandlers[interrupt];
        const primary = line?.primary;
        const slots = primary?.subInterruptCount ??
            (line && (line.subInterruptCalls || Object.keys(line.handlers).length) ? SUB_INTERRUPT_COUNT : 0);
        if (slots && (index < -1 || index >= slots)) return Errors.ERROR_KERNEL_ILLEGAL_INTRCODE;
        const isSub = slots > 0 && index >= 0;
        const handler = isSub ? line?.handlers[index] : primary;
        const address = handler?.address ?? 0;
        if (!isSub && !address) return Errors.ERROR_KERNEL_NOTFOUND_HANDLER;
        const enabled = !!address && handler?.enabled && (!isSub || !primary || primary.enabled);
        const gp = handler?.registrationGp ?? handler?.cpuState?.GP ?? 0;
        const log = isSub ? undefined : line?.log;
        const count = isSub ? line?.subInterruptCalls?.[index] : log?.count;
        info.sliceFrom(4).writeUInt32(address | (handler?.encodedAddressFlags ?? 0))
            .writeUInt32(handler?.argument ?? 0).writeUInt32(gp)
            .writeUInt16(interrupt).writeUInt16(isSub ? 0 : slots)
            .writeUInt16(address && (isSub || interrupt < 64) ? 3 : 0).writeUInt16(Number(!!enabled)).writeUInt32(count ?? 0);
        // The firmware leaves word 28 untouched. Subinterrupt records start with zeroed timing fields.
        info.sliceFrom(32).writeUInt64(log?.total ?? Integer64.ZERO)
            .writeUInt64(log?.min ?? (isSub ? Integer64.ZERO : CLEARED_LOG_MIN)).writeUInt64(log?.max ?? Integer64.ZERO);
        return 0;
    }

    @nativeFunction(0xF987B1F0, 150)
    @I32 sceKernelReleaseIntrHandler(@U32 interrupt: PspInterrupts) {
        if (interrupt > PspInterrupts.PSP_NUMBER_INTERRUPTS) return Errors.ERROR_KERNEL_ILLEGAL_INTRCODE;
        const line = this.context.interruptManager.get(interrupt);
        if (!line.primary) return Errors.ERROR_KERNEL_NOTFOUND_HANDLER;
        line.primary.enabled = false;
        line.primary = undefined;
        line.subInterruptCalls = undefined;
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

    @nativeFunction(0x5CB5A78B, 150)
    @nativeFunction(0xC495F536, 660)
    @I32 sceKernelSuspendSubIntr(@CPUSTATE state: CpuState, @U32 interrupt: PspInterrupts, @U32 index: number, @U32 output: number) {
        return this.subInterrupts.setSubInterruptState(state, interrupt, index, output, 'suspend', true);
    }

    @nativeFunction(0x7860E0DC, 150)
    @nativeFunction(0x2980AE03, 660)
    @I32 sceKernelResumeSubIntr(@CPUSTATE state: CpuState, @U32 interrupt: PspInterrupts, @U32 index: number, @U32 flags: number) {
        return this.subInterrupts.setSubInterruptState(state, interrupt, index, flags, 'resume', true);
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

    @nativeFunction(0xCD36EB65, 660)
    @U32 sceKernelGetUserIntrStack() { return this.context.interruptManager.getUserInterruptStack(); }

    @nativeFunction(0xAF799F96, 660)
    @I32 sceKernelCallUserIntrHandler(@CPUSTATE state: CpuState, @U32 firstArgument: number, @U32 secondArgument: number,
        @U32 thirdArgument: number, @U32 fourthArgument: number, @U32 address: number, @U32 top: number) {
        const {interruptManager, memory} = this.context;
        if ((address | 0) <= 0 || (address & 3) || !memory.isValidRange(address, 4)) return Errors.ERROR_KERNEL_ILLEGAL_ADDR;
        if (!interruptManager.isUserInterruptStackPointer(top)) return Errors.ERROR_KERNEL_INVALID_STACK_ADDRESS;
        return interruptManager.callUserInterruptHandler(state, top, address,
            [firstArgument, secondArgument, thirdArgument, fourthArgument]);
    }

    @nativeFunction(0xCDC86B64, 150)
    @nativeFunction(0x0C5F7AE3, 660)
    @I32 sceKernelCallSubIntrHandler(@CPUSTATE state: CpuState, @U32 interrupt: PspInterrupts,
        @U32 index: number, @U32 firstArgument: number, @U32 thirdArgument: number) {
        const {interruptManager} = this.context;
        const handler = interruptManager.interruptHandlers[interrupt]?.handlers[index];
        if (!handler?.address) return Errors.ERROR_KERNEL_NOTFOUND_HANDLER;
        const gp = handler.registrationGp ?? handler.cpuState?.GP;
        return interruptManager.withSubInterruptMonitor(state, handler, firstArgument, thirdArgument, () => {
            const args = [firstArgument, handler.argument, thirdArgument];
            if (!interruptManager.usesUserInterruptStack(handler)) return interruptManager.callGuestHandler(state, handler.address, args, gp);
            const top = interruptManager.getUserInterruptStack();
            if (!interruptManager.isUserInterruptStackPointer(top)) return Errors.ERROR_KERNEL_INVALID_STACK_ADDRESS;
            args.push(0);
            return interruptManager.callUserInterruptHandler(state, top, handler.address, args, gp);
        });
    }
}
