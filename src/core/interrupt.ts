import "../emu/global"

import {NumberDictionary, Signal0} from "../global/utils";
import {CpuSpecialAddresses, CpuState} from "./cpu/cpu_core";
import {CpuExecutor} from "./cpu/cpu_executor";

export class InterruptHandler {
	enabled = false;
	address = 0;
	argument = 0;
	cpuState: CpuState|null = null;
    registrationGp?: number;
    encodedAddressFlags?: number;
    subInterruptCount?: number;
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
				cpu.preserveRegisters(() => {
					cpu.RA = CpuSpecialAddresses.EXIT_INTERRUPT;
                    const gp = item.registrationGp ?? item.cpuState?.GP;
                    if (gp !== undefined) cpu.GP = gp;
					cpu.setGPR(4, item.firstArgument ?? item.no);
					cpu.setGPR(5, item.argument);
                    if (item.primary) cpu.setGPR(6, cpu.PC);
					item.prepare?.(cpu);
					cpu.insideInterrupt = true;
					cpu.setPC(item.address);
					CpuExecutor.executeAtPC(cpu);
					item.onResult?.(cpu.V0);
				});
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
