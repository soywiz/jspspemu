import {registerStateCallback, registerStatePrototype} from "../../global/state_callback";
import {CpuState} from "../../core/cpu/cpu_core";
import {InterruptHandler, InterruptManager, PspInterrupts} from "../../core/interrupt";
import {Integer64} from "../../global/int64";
import {Stream} from "../../global/stream";
import {KernelObjectCollection, KernelObjects, KernelObjectType} from "./kernelobjects";
import {SceKernelErrors} from "../SceKernelErrors";
import {KernelClock} from "./kernelclock";

const statusSize = 72;
const minimumInterval = 250;
const maximumInterval = 2 ** 52;

class VTimer {
    base = 0;
    active = false;
    current = Integer64.ZERO;
    schedule = Integer64.ZERO;
    address = 0;
    common = 0;
    globalPointer = 0;
    disarm: (() => void) | undefined;

    constructor(readonly name: string) { }
}

export class VTimerManager {
    private static readonly prepareTimer = registerStateCallback('vTimer.prepare', (
        {manager, id, timer}: {manager: VTimerManager, id: number, timer: VTimer}, state: CpuState,
    ) => manager.prepareHandler(id, timer, state));
    private static readonly finishTimer = registerStateCallback('vTimer.finish', (
        {manager, id, timer, handler}: {manager: VTimerManager, id: number, timer: VTimer, handler: InterruptHandler}, result: number,
    ) => {
        manager.executingId = 0;
        if (!handler.enabled) return;
        if (result === 0) timer.address = 0;
        else timer.schedule = timer.schedule.add(Integer64.fromUnsignedInt(result));
        manager.arm(id, timer);
    });
    private static readonly enqueueTimer = registerStateCallback('vTimer.enqueue', (
        {interrupts, handler}: {interrupts: InterruptManager, handler: InterruptHandler},
    ) => interrupts.enqueue(handler));
    private static readonly cancelTimer = registerStateCallback('vTimer.cancel', (
        {handler, cancel}: {handler: InterruptHandler, cancel: () => void},
    ) => {
        handler.enabled = false;
        cancel();
    });
    // Keep virtual timer IDs distinct from the ordinary thread IDs.
    private readonly timers: KernelObjectCollection<VTimer>;
    private executingId = 0;

    constructor(private clock: KernelClock, private interrupts: InterruptManager, registry: KernelObjects) {
        this.timers = new KernelObjectCollection(registry, KernelObjectType.VTimer);
    }

    create(name: string | null) {
        if (name === null) return SceKernelErrors.ERROR_ERROR;
        return this.timers.allocate(new VTimer(name.slice(0, 31)));
    }

    delete(id: number) {
        const timer = this.timers.get(id);
        if (!timer) return SceKernelErrors.ERROR_KERNEL_NOT_FOUND_VTIMER;
        timer.disarm?.();
        this.timers.remove(id);
        return 0;
    }

    start(id: number) {
        this.clock.advance(12200);
        if (id === this.executingId) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_VTIMER;
        const timer = this.timers.get(id);
        if (!timer) return SceKernelErrors.ERROR_KERNEL_NOT_FOUND_VTIMER;
        if (timer.active) return 1;
        timer.base = Math.floor(this.clock.microseconds);
        timer.active = true;
        this.arm(id, timer);
        return 0;
    }

    stop(id: number) {
        if (id === this.executingId) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_VTIMER;
        const timer = this.timers.get(id);
        if (!timer) return SceKernelErrors.ERROR_KERNEL_NOT_FOUND_VTIMER;
        if (!timer.active) return 0;
        timer.current = this.getCurrent(timer);
        timer.active = false;
        timer.base = 0;
        this.arm(id, timer);
        return 1;
    }

    getTime(id: number, base: boolean) {
        const timer = this.timers.get(id);
        return timer ? (base ? Integer64.fromNumber(timer.base) : this.getCurrent(timer)) : undefined;
    }

    setTime(id: number, value: Integer64) {
        const timer = this.timers.get(id);
        if (!timer) return undefined;
        const elapsed = this.getElapsed(timer);
        const previous = timer.current.add(elapsed);
        timer.current = value.sub(elapsed);
        this.arm(id, timer);
        return previous;
    }

    setHandler(id: number, schedule: Integer64, address: number, common: number, globalPointer: number, wide: boolean) {
        this.clock.advance(900);
        if (id === this.executingId) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_VTIMER;
        const timer = this.timers.get(id);
        if (!timer) return SceKernelErrors.ERROR_KERNEL_NOT_FOUND_VTIMER;
        if (!wide) this.clock.advance(2000);
        timer.address = address;
        if (address) {
            timer.schedule = schedule;
            timer.common = common;
            timer.globalPointer = globalPointer;
        }
        this.arm(id, timer);
        return 0;
    }

    cancelHandler(id: number) {
        if (id === this.executingId) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_VTIMER;
        const timer = this.timers.get(id);
        if (!timer) return SceKernelErrors.ERROR_KERNEL_NOT_FOUND_VTIMER;
        timer.address = 0;
        this.arm(id, timer);
        return 0;
    }

    refer(id: number, output: Stream | null) {
        const timer = this.timers.get(id);
        if (!timer) return SceKernelErrors.ERROR_KERNEL_NOT_FOUND_VTIMER;
        if (!output || output.available < 4) return 0;
        const size = Math.min(output.clone().readUInt32(), output.available, statusSize);
        const status = Stream.fromSize(statusSize);
        status.writeInt32(statusSize);
        status.writeString(timer.name.padEnd(32, "\0"));
        status.writeInt32(Number(timer.active));
        status.writeInt64(Integer64.fromNumber(timer.base));
        status.writeInt64(this.getCurrent(timer));
        status.writeInt64(timer.schedule);
        status.writeInt32(timer.address);
        status.writeInt32(timer.common);
        output.writeBytes(status.sliceWithLength(0, size).readBytes(size));
        return 0;
    }

    private getElapsed(timer: VTimer) {
        return timer.active ? Integer64.fromNumber(Math.floor(this.clock.microseconds) - timer.base) : Integer64.ZERO;
    }

    private getCurrent(timer: VTimer) {
        return timer.current.add(this.getElapsed(timer));
    }

    private arm(id: number, timer: VTimer) {
        timer.disarm?.();
        timer.disarm = undefined;
        if (!timer.active || !timer.address) return;

        const remaining = timer.schedule.sub(this.getCurrent(timer)).getNumber();
        const delay = Math.min(Math.max(remaining, minimumInterval), maximumInterval);
        const handler = new InterruptHandler(id, PspInterrupts.PSP_SYSTIMER1_INT);
        handler.address = timer.address;
        handler.enabled = true;
        handler.prepare = VTimerManager.prepareTimer({manager: this, id, timer});
        handler.onResult = VTimerManager.finishTimer({manager: this, id, timer, handler});
        const cancel = this.clock.schedule(delay, VTimerManager.enqueueTimer({interrupts: this.interrupts, handler}));
        timer.disarm = VTimerManager.cancelTimer({handler, cancel});
    }

    private prepareHandler(id: number, timer: VTimer, state: CpuState) {
        const top = state.SP;
        state.SP = top - 48;
        state.GP = timer.globalPointer;
        const args = state.memory.getPointerStream(top - 16, 16);
        if (args && args.available >= 16) {
            args.writeInt64(timer.schedule);
            args.writeInt64(this.getCurrent(timer));
        }
        state.setGPR(4, id);
        state.setGPR(5, top - 16);
        state.setGPR(6, top - 8);
        state.setGPR(7, timer.common);
        this.executingId = id;
    }
}

registerStatePrototype('VTimer', VTimer.prototype);
