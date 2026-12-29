import "../emu/global"

import {NumberDictionary, ProgramExitException, Signal0} from "../global/utils";
import {CpuSpecialAddresses, CpuState} from "./cpu/cpu_core";
import {CpuExecutor} from "./cpu/cpu_executor";
import {Integer64} from "../global/int64";

export const USER_INTERRUPT_STACK_SIZE = 0x2000;
const USER_INTERRUPT_FRAME_SIZE = 32;
const USER_INTERRUPT_STACK_RESERVE = 640;

function compareUnsignedTicks(left: Integer64, right: Integer64) {
    return (left.high >>> 0) - (right.high >>> 0) || left.lowUnsigned - right.lowUnsigned;
}

export class InterruptHandler {
	enabled = false;
	address = 0;
	argument = 0;
	cpuState: CpuState|null = null;
    registrationGp?: number;
    encodedAddressFlags?: number;
    subInterruptCount?: number;
    subInterruptCallbacks?: number;
    userSubInterrupts?: NumberDictionary<boolean>;
    subInterruptOwner?: InterruptHandler;
    logging?: boolean;
    firstArgument?: number;
    onEnter?: () => void;
    onExit?: () => void;
    prepare?: (state: CpuState) => void;
    onResult?: (value: number) => void;

	constructor(public no:number, readonly interrupt: PspInterrupts, readonly primary = false) {
	}
}

export class InterruptHandlers {
	handlers: NumberDictionary<InterruptHandler> = {};
    primary?: InterruptHandler;
    logging?: boolean;
    log?: { count: number; total: Integer64; min: Integer64; max: Integer64 };
    subInterruptCalls?: NumberDictionary<number>;

	constructor(public pspInterrupt: PspInterrupts) {
	}

	get(handlerIndex: number) {
		if (!this.handlers[handlerIndex]) this.handlers[handlerIndex] = new InterruptHandler(handlerIndex, this.pspInterrupt);
		return this.handlers[handlerIndex];
	}

	remove(handlerIndex: number) {
		const handler = this.handlers[handlerIndex];
		if (handler) handler.enabled = false;
		delete this.handlers[handlerIndex];
	}

	has(handlerIndex: number) {
		return (this.handlers[handlerIndex] !== undefined);
	}

    record(elapsed: Integer64) {
        const previous = this.log;
        this.log = previous ? {
            count: (previous.count + 1) >>> 0,
            total: previous.total.add(elapsed),
            min: compareUnsignedTicks(elapsed, previous.min) < 0 ? elapsed : previous.min,
            max: compareUnsignedTicks(elapsed, previous.max) > 0 ? elapsed : previous.max,
        } : {count: 1, total: elapsed, min: elapsed, max: elapsed};
    }
}

export class InterruptManager {
    // The host transport must stay out of guest snapshots.
    private static readonly sources = new WeakMap<InterruptManager, () => InterruptHandler | undefined>();

    setExternalSource(poll?: () => InterruptHandler | undefined) {
        if (poll) InterruptManager.sources.set(this, poll);
        else InterruptManager.sources.delete(this);
    }

	enabled: boolean = true;
	interruptHandlers: NumberDictionary<InterruptHandlers> = {};
	event = new Signal0();
	queue = <InterruptHandler[]>[];
    private activeHandler?: InterruptHandler;
    defaultLogging = false;
    profiler?: { before: number; after: number; gp: number };
    subInterruptMonitor?: { before: number; after: number; gp: number };
    userInterruptStack?: { top: number; word: number };
    private activeUserInterruptState?: CpuState;
    private userInterruptDepth?: number;
    get currentInterrupt() { return this.activeHandler?.interrupt; }
    get inTimerHandler() {
        const handler = this.activeHandler;
        // Alarm and virtual timer handlers have a result callback. Raw subinterrupts on the same lines do not.
        return !!handler?.onResult && (handler.interrupt === PspInterrupts.PSP_SYSTIMER0_INT || handler.interrupt === PspInterrupts.PSP_SYSTIMER1_INT);
    }
    // Local handlers enter synchronously. A worker can publish an interrupt
    // before the CPU has had a chance to enter its callback.
    isInTransit(_handler: InterruptHandler) { return false; }
    private interruptPending = false;
    interruptSequence = 0;
    stateForInterrupt?: () => CpuState;

	suspend() {
        const currentFlags = Number(this.enabled);
		this.enabled = false;
		return currentFlags;
	}

	resume(value: number) {
		this.enabled = (value & 1) !== 0;
	}

    getUserInterruptStack() {
        return this.activeUserInterruptState?.SP ?? this.userInterruptStack?.top ?? 0;
    }

    isUserInterruptStackPointer(top: number) {
        const stack = this.userInterruptStack;
        return !!stack && !(top & 3) && top <= stack.top &&
            top - USER_INTERRUPT_FRAME_SIZE >= stack.top - USER_INTERRUPT_STACK_SIZE + USER_INTERRUPT_STACK_RESERVE;
    }

    usesUserInterruptStack(handler: InterruptHandler) {
        return !!this.userInterruptStack && !handler.primary && (handler.address | 0) >= 0 &&
            this.interruptHandlers[handler.interrupt]?.handlers[handler.no] === handler;
    }

    withUserInterruptStack<T>(state: CpuState, top: number, run: () => T): T {
        if (!this.isUserInterruptStackPointer(top)) throw new ProgramExitException('Invalid user interrupt stack pointer');
        const {word} = this.userInterruptStack!;
        const {memory, SP} = state;
        const previousState = this.activeUserInterruptState;
        const previousDepth = this.userInterruptDepth ?? 0;
        const savedWord = word ? memory.lwu(word) : 0;
        if (word) memory.sw(word, 0);
        state.SP = top - USER_INTERRUPT_FRAME_SIZE;
        this.activeUserInterruptState = state;
        this.userInterruptDepth = previousDepth + 1;
        try {
            return run();
        } finally {
            this.activeUserInterruptState = previousState;
            this.userInterruptDepth = previousDepth;
            state.SP = SP;
            if (word) memory.sw(word, savedWord);
        }
    }

    callUserInterruptHandler(state: CpuState, top: number, address: number, args: number[], gp?: number) {
        return this.withUserInterruptStack(state, top, () => this.callGuestHandler(state, address, args, gp));
    }

    callGuestHandler(state: CpuState, address: number, args: number[], gp?: number, inInterrupt = state.insideInterrupt) {
        return state.preserveRegisters(() => {
            state.RA = CpuSpecialAddresses.EXIT_INTERRUPT;
            state.insideInterrupt = inInterrupt;
            if (gp !== undefined) state.GP = gp;
            args.forEach((value, index) => state.setGPR(4 + index, value));
            state.setPC(address);
            // An import called by the handler can end a dynarec block before the handler returns.
            CpuExecutor.executeAtPC(state);
            return state.V0;
        });
    }

    withSubInterruptMonitor(state: CpuState, handler: InterruptHandler, first: number, third: number,
                            invoke: () => number, inInterrupt = state.insideInterrupt) {
        const monitor = this.subInterruptMonitor;
        const line = this.interruptHandlers[handler.interrupt];
        if (!monitor || line?.handlers[handler.no] !== handler) return invoke();
        const args = [handler.interrupt, handler.no, first, handler.argument, third, handler.address, this.userInterruptDepth ?? 0];
        if (monitor.before) {
            if (handler.logging) {
                const counts = line.subInterruptCalls ??= {};
                counts[handler.no] = ((counts[handler.no] ?? 0) + 1) >>> 0;
            }
            this.callGuestHandler(state, monitor.before, args, monitor.gp, inInterrupt);
        }
        const result = invoke();
        const updated = this.subInterruptMonitor;
        if (updated?.after) {
            args[5] = result;
            args[6] = this.userInterruptDepth ?? 0;
            this.callGuestHandler(state, updated.after, args, updated.gp, inInterrupt);
        }
        return result;
    }

	get(pspInterrupt: PspInterrupts) {
		if (!this.interruptHandlers[pspInterrupt]) this.interruptHandlers[pspInterrupt] = new InterruptHandlers(pspInterrupt);
		return this.interruptHandlers[pspInterrupt];
	}

    enableSubInterrupt(interrupt: PspInterrupts, index: number) {
        const handler = this.get(interrupt).get(index);
        if (handler.enabled) return;
        handler.enabled = true;

        // The hardware can still visit a newly enabled slot after the one it is executing.
        if (!handler.address || this.activeHandler?.interrupt !== interrupt || index <= this.activeHandler.no || this.queue.includes(handler)) return;
        const next = this.queue.findIndex(queued => queued.interrupt !== interrupt || queued.no > index);
        this.queue.splice(next < 0 ? this.queue.length : next, 0, handler);
    }

    hasEnabledHandler(interrupt: PspInterrupts) {
        const line = this.interruptHandlers[interrupt];
        if (line?.primary) return line.primary.enabled;
        return !!line && Object.values(line.handlers).some(handler => handler.enabled && handler.address);
    }

	interrupt(pspInterrupt: PspInterrupts) {
        const line = this.get(pspInterrupt);
        if (line.primary && !line.primary.enabled) return;
        this.interruptPending = true;
        const handlers = line.primary ? [line.primary] : Object.values(line.handlers);
        for (const handler of handlers) {
			if (handler.enabled && handler.address && !this.queue.includes(handler)) this.queue.push(handler);
		}
        this.execute(null);
	}

    enqueue(handler: InterruptHandler) {
        this.queueHandler(handler);
        this.execute(null);
    }

    queueHandler(handler: InterruptHandler) {
        this.interruptPending = true;
        this.queue.push(handler);
    }

    pollPending() {
        if (!this.enabled || this.activeHandler) return false;
        const external = InterruptManager.sources.get(this)?.();
        if (external) this.queueHandler(external);
        return this.interruptPending || this.queue.length > 0;
    }

	execute(_state: CpuState | null) {
        if (!this.pollPending()) return;
        if (this.interruptPending) {
            // The kernel takes the exception even when no guest subinterrupt handler is registered.
            this.interruptPending = false;
            this.interruptSequence++;
        }
		while (this.enabled && this.queue.length > 0) {
			const item = this.queue.shift()!
            if (!item.enabled) continue;
			this.activeHandler = item;
            let state: CpuState | null | undefined;
			try {
                item.onEnter?.();
                if (!item.address) continue;
                const cpu = state = this.stateForInterrupt?.() ?? _state ?? item.cpuState;
                if (!cpu) continue;
                const firstArgument = item.firstArgument ?? item.no;
				const run = () => cpu.preserveRegisters(() => {
					const interruptedPc = cpu.PC;
                    const profiler = item.primary ? this.profiler : undefined;
                    const line = profiler ? this.interruptHandlers[item.interrupt] : undefined;
                    const clock = line?.logging ? cpu.kernelClock : undefined;
                    // InterruptMan measures both profiling hooks along with the primary handler.
                    const start = clock?.readCpuCountWide(false);
                    if (profiler) this.callGuestHandler(cpu, profiler.before,
                        [firstArgument, item.argument, interruptedPc, item.address], profiler.gp, true);
					cpu.RA = CpuSpecialAddresses.EXIT_INTERRUPT;
                    const gp = item.registrationGp ?? item.cpuState?.GP;
                    if (gp !== undefined) cpu.GP = gp;
					cpu.setGPR(4, firstArgument);
					cpu.setGPR(5, item.argument);
                    if (item.primary) cpu.setGPR(6, interruptedPc);
					item.prepare?.(cpu);
					cpu.insideInterrupt = true;
					cpu.setPC(item.address);
					CpuExecutor.executeAtPC(cpu);
                    const result = cpu.V0;
                    // This dispatcher runs primary handlers at interrupt depth one.
                    if (profiler) this.callGuestHandler(cpu, profiler.after,
                        [firstArgument, item.argument, interruptedPc, result, 1], profiler.gp, true);
                    if (clock && start && line?.logging) line.record(clock.readCpuCountWide(false).sub(start));
					item.onResult?.(result);
                    return result;
				});
                const invoke = this.usesUserInterruptStack(item)
                    ? () => this.withUserInterruptStack(cpu, this.getUserInterruptStack(), run) : run;
                if (!item.primary && this.subInterruptMonitor) {
                    this.withSubInterruptMonitor(cpu, item, firstArgument, cpu.getGPR(6), invoke, true);
                } else invoke();
			} finally {
                state?.clearLoadLink();
				this.activeHandler = undefined;
                item.onExit?.();
			}
		}
	}
}

export enum PspInterrupts {
	PSP_GPIO_INT = 4,
	PSP_ATA_INT = 5,
	PSP_UMD_INT = 6,
	PSP_MSCM0_INT = 7,
	PSP_WLAN_INT = 8,
	PSP_AUDIO_INT = 10,
	PSP_I2C_INT = 12,
	PSP_SIRCS_INT = 14,
	PSP_SYSTIMER0_INT = 15,
	PSP_SYSTIMER1_INT = 16,
	PSP_SYSTIMER2_INT = 17,
	PSP_SYSTIMER3_INT = 18,
	PSP_THREAD0_INT = 19,
	PSP_NAND_INT = 20,
	PSP_DMACPLUS_INT = 21,
	PSP_DMA0_INT = 22,
	PSP_DMA1_INT = 23,
	PSP_MEMLMD_INT = 24,
	PSP_GE_INT = 25,
	PSP_VBLANK_INT = 30, // 0x1E
	PSP_MECODEC_INT = 31,
	PSP_HPREMOTE_INT = 36,
	PSP_MSCM1_INT = 60,
	PSP_MSCM2_INT = 61,
	PSP_THREAD1_INT = 65,
	PSP_INTERRUPT_INT = 66,
	PSP_NUMBER_INTERRUPTS = 67,
}
