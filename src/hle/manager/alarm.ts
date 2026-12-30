import {CpuState} from "../../core/cpu/cpu_core";
import {InterruptHandler, InterruptManager, PspInterrupts} from "../../core/interrupt";
import {Integer64} from "../../global/int64";
import {registerStateCallback} from "../../global/state_callback";
import {Stream} from "../../global/stream";
import {KernelObjectCollection, KernelObjects, KernelObjectType} from "./kernelobjects";
import {SceKernelErrors} from "../SceKernelErrors";
import {KernelClock} from "./kernelclock";

const statusSize = 20;
// Cycle costs measured at the default PSP CPU clock.
const setupCycles = 4440;
const interruptEntryCycles = 3330;
const interruptReturnCycles = 11100;
const minimumFirstDelay = 215;
const maximumDelay = 2 ** 52;

interface Alarm {
    handler?: InterruptHandler;
    common?: number;
    deadline: Integer64;
    cancelTimer: () => void;
}

type GuestAlarm = Alarm & {handler: InterruptHandler};

export class AlarmManager {
    private static readonly dispatchAlarm = registerStateCallback('alarm.dispatch', (
        {manager, alarm}: {manager: AlarmManager, alarm: GuestAlarm},
    ) => {
        manager.clock.advance(interruptEntryCycles);
        manager.interrupts.enqueue(alarm.handler);
    });
    private static readonly finishAlarm = registerStateCallback('alarm.finish', (
        {manager, alarm, id}: {manager: AlarmManager, alarm: GuestAlarm, id: number}, result: number,
    ) => {
        manager.clock.advance(interruptReturnCycles);
        if (!alarm.handler.enabled) return;
        if (result <= 0) {
            manager.cancel(id);
            return;
        }
        const now = manager.clock.microseconds;
        // Repeat from the previous deadline while it is still possible to keep the cadence.
        const next = alarm.deadline.getNumber() + result;
        const timeout = next > now ? next - now : result;
        alarm.deadline = Integer64.fromNumber(now + timeout);
        manager.arm(alarm, timeout);
    });
    private static readonly fireInternalAlarm = registerStateCallback('alarm.fireInternal', (
        {manager, id, callback}: {manager: AlarmManager, id: number, callback: () => void},
    ) => {
        manager.alarms.remove(id);
        callback();
    });
    private readonly alarms: KernelObjectCollection<Alarm>;

    constructor(private clock: KernelClock, private interrupts: InterruptManager, registry: KernelObjects) {
        this.alarms = new KernelObjectCollection(registry, KernelObjectType.Alarm);
    }

    create(delay: Integer64, address: number, common: number, state: CpuState) {
        if (!state.memory.isValidAddress(address)) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR;

        this.clock.advance(setupCycles);
        const now = Integer64.fromNumber(this.clock.microseconds);
        const handler = new InterruptHandler(0, PspInterrupts.PSP_SYSTIMER0_INT);
        handler.address = address;
        handler.enabled = true;
        handler.firstArgument = common;
        handler.cpuState = state;
        const alarm: GuestAlarm = {
            handler,
            deadline: now.add(delay),
            cancelTimer: () => {},
        };
        const id = this.alarms.allocate(alarm);
        handler.onResult = AlarmManager.finishAlarm({manager: this, alarm, id});
        const delayUs = delay.high < 0 ? maximumDelay : delay.getNumber();
        // The timer has a minimum arming delay and status reports the requested deadline.
        this.arm(alarm, Math.max(minimumFirstDelay, Math.min(delayUs, maximumDelay)));
        this.clock.advance(setupCycles);
        return id;
    }

    createInternal(delay: number, common: number, callback: () => void) {
        this.clock.advance(setupCycles);
        const alarm: Alarm = {common, deadline: Integer64.fromNumber(this.clock.microseconds + delay), cancelTimer: () => {}};
        const id = this.alarms.allocate(alarm);
        alarm.cancelTimer = this.clock.schedule(Math.max(minimumFirstDelay, delay), AlarmManager.fireInternalAlarm({manager: this, id, callback}));
        this.clock.advance(setupCycles);
        return id;
    }

    cancel(id: number) {
        const alarm = this.alarms.get(id);
        if (!alarm) return SceKernelErrors.ERROR_KERNEL_NOT_FOUND_ALARM;
        if (alarm.handler) alarm.handler.enabled = false;
        alarm.cancelTimer();
        this.alarms.remove(id);
        return 0;
    }

    refer(id: number, info: Stream | null) {
        const alarm = this.alarms.get(id);
        if (!alarm) return SceKernelErrors.ERROR_KERNEL_NOT_FOUND_ALARM;
        if (!info || info.available < statusSize) return -1;

        const size = info.clone().readUInt32();
        if (size > 0) info.writeInt32(statusSize);
        if (size > 4) info.writeInt64(alarm.deadline);
        if (size > 12) info.writeInt32(alarm.handler?.address ?? 0);
        if (size > 16) info.writeInt32(alarm.handler?.firstArgument ?? alarm.common ?? 0);
        return 0;
    }

    private arm(alarm: GuestAlarm, delay: number) {
        alarm.cancelTimer = this.clock.schedule(delay, AlarmManager.dispatchAlarm({manager: this, alarm}));
    }
}
