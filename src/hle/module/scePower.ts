import { SceKernelErrors } from '../SceKernelErrors';
import {EmulatorContext} from "../../emu/context";
import {Battery, ChargingEnum} from "../../core/battery";
import {PspCtrlButtons} from "../../core/controller";
import type {CpuState} from "../../core/cpu/cpu_core";
import {InterruptHandler, PspInterrupts} from "../../core/interrupt";
import {Memory} from "../../core/memory";
import {pspModelForMemory} from "../../core/psp_model";
import {Integer64} from "../../global/int64";
import {registerStateCallback} from "../../global/state_callback";
import {Stream} from "../../global/stream";
import {AcceptCallbacks} from "../../global/utils";
import {OutOfMemoryError} from "../manager/memory";
import {PspThreadAttributes, Thread} from "../manager/thread";
import {KernelWaitQueue} from "../manager/waitqueue";
import {CPUSTATE, F32, I32, I64, nativeFunction, PTR, THREAD, U32} from "../utils";
import {InitForKernel} from "./InitForKernel";
import {sceSyscon_driver} from "./sceSyscon";
import {sceSysEventForKernel} from "./sceSysEventForKernel";
import {SysMemForKernel} from "./SysMemForKernel";
import {SysMemUserForUser} from "./SysMemUserForUser";

const PLL_FREQUENCIES = [190.285721, 222, 266.399994, 333];
const BUS_FREQUENCIES = [95.142860, 111, 133.199997, 166.5];
const BUS_FREQUENCIES_DIRECT = [94.956673, 111, 132.939331, 165.848343];
const PLL_TRANSITION_DELAYS = [15700, 150000, 16600];
const MAX_DIVIDER_STEPS = 511;
const USER_CALLBACK_SLOTS = 16;
const TOTAL_CALLBACK_SLOTS = 32;
const IDLE_SLOTS = 8;
const VBLANK_POWER_SUBINTERRUPT = 26;
const IDLE_IGNORE_AC = 0x100;
const IDLE_IGNORE_TICK = 0x200;
const SYSCON_BATTERY_CHARGING = 0x80;
const AC_CHARGING_FORBIDDEN = 2;
const USB_CHARGING_SUPPLY_LOST = 3;
const PERMIT_CHARGING_DELAY_US = 5_000_000;
const USB_CHARGING_SUPPLY_TIMEOUT_US = 5_000_000;
const BATTERY_POLL_INTERVAL_US = 5_000_000;
const BATTERY_DETECTION_INTERVAL_US = 20_000;
const DEFAULT_IDLE_ENABLED = (1 << IDLE_SLOTS) - 1;
const POWER_SWITCH_PRESS_US = 150_000;
const SUSPEND_POLL_US = 10_000;
const RESUME_SETTLE_US = 5_000;
const HARDWARE_REQUEST_SUSPEND = 2;
const POWER_SWITCH_CALLBACK = 1;
const POWER_SWITCH_TRANSITION = 2;
const SUSPEND_EVENTS = 0xff00;
const RESUME_EVENTS = 0xff0000;
const SUSPEND_QUERY = 0x100;
const SUSPEND_CANCELED = 0x101;
const SUSPEND_START = 0x102;
const DEFAULT_WAKEUP_CONDITION = 8;
const SYSCON_CLOCK_PERIOD_US = 500_000;
const POWER_EVENT_FRAME_SIZE = 0x1a0;
const POWER_EVENT_NAME_OFFSET = 0x140;
const POWER_EVENT_NAME_STRIDE = 12;
const POWER_EVENT_NAMES = ['query', 'phase2', 'phase1', 'freeze', 'phase0', 'melt', 'completed'] as const;
const enum PowerEventName { Query, Phase2, Phase1, Freeze, Phase0, Melt, Completed }
const enum IdlePhase { Registered, Counting, Expired }
const enum BatteryAvailability { Absent, Detecting, Available }
type PowerLockOwner = 'user' | 'kernel';
type PowerPhase = 'preparing' | 'sleeping' | 'resuming' | 'off';

interface IdleSlot {
    base: number;
    due: Integer64;
    attributes: number;
    address: number;
    common: number;
    gp: number;
    reset: boolean;
    phase: IdlePhase;
}

interface PowerCallbackState {
    mode: number;
    pendingEvents: number;
    notifiedFlags: number;
}

export class scePower {
    constructor(private context: EmulatorContext) { }

    private static readonly onIdleVblank = registerStateCallback('power.onIdleVblank', (power: scePower) => power.onIdleVblank());
    private static readonly advanceIdle = registerStateCallback('power.advanceIdle', (power: scePower) => power.advanceIdle());
    private static readonly runSuspend = registerStateCallback('power.runSuspend', (power: scePower) => power.runSuspend());
    private static readonly finishResume = registerStateCallback('power.finishResume', (power: scePower) => power.finishResume());
    private static readonly releaseSwitch = registerStateCallback('power.releaseSwitch', (power: scePower) => power.releaseSwitch());
    private static readonly permitCharging = registerStateCallback('power.permitCharging', (power: scePower) => {
        power.cancelPermitCharging = undefined;
        power.context.battery.acChargingAllowed = true;
    });
    private static readonly pollBattery = registerStateCallback('power.pollBattery', (power: scePower) => power.pollBattery());
    private static readonly checkUsbChargingSupply = registerStateCallback('power.checkUsbChargingSupply',
        (power: scePower) => power.checkUsbChargingSupply());
    private static readonly prepareIdleCall = registerStateCallback('power.prepareIdleCall',
        ({gp, common}: {gp: number; common: number}, state: CpuState) => {
            state.GP = gp;
            state.setGPR(6, common);
        });
    private idleSlots?: IdleSlot[];
    private idleEnabled?: number;
    private idleVblankUs = 0;
    private idleInterrupt?: InterruptHandler;
    private powerLocks?: Record<PowerLockOwner, number>;
    private chargingInhibitions = 0;
    private cancelPermitCharging?: () => void;
    private usbChargingEnabled?: boolean;
    private usbChargingForSession?: boolean;
    private usbChargingSupplyLost?: boolean;
    private cancelUsbChargingCheck?: () => void;
    private polledBatteryAvailability?: BatteryAvailability;
    private cancelBatteryPoll?: () => void;
    private phase?: PowerPhase;
    private switchMode?: number;
    private powerFlags?: number;
    private softwareSuspend?: boolean | 'touchAndGo';
    private nextSoftwareSuspend?: boolean | 'touchAndGo';
    private softwareStandby?: boolean;
    private nextSoftwareStandby?: boolean;
    private standingBy = false;
    private resumeImmediately = false;
    private resumeAfterWlanWake?: boolean;
    private hardwareSuspend?: boolean;
    private switchRelease?: () => void;
    private resumeCount?: number;
    private workerScheduled?: boolean;
    private requestWaiters?: KernelWaitQueue<void>;
    private nextRequestWaiters?: KernelWaitQueue<void>;
    private lockWaiters?: KernelWaitQueue<void>;
    private systemEventWorker?: Thread;
    private sysconBeforeSuspend?: number;
    private wakeupCondition?: number;
    private resumeEventsStarted?: boolean;

    private idleTime() {
        return Math.floor(this.context.threadManager.clock.microseconds);
    }

    private getIdleSlots() {
        if (!this.idleSlots) {
            this.idleSlots = Array.from({length: IDLE_SLOTS}, () => ({
                base: 0, due: Integer64.ZERO, attributes: 0, address: 0, common: 0, gp: 0, reset: false, phase: IdlePhase.Counting,
            }));
            this.idleVblankUs = this.idleTime();
            this.idleInterrupt = new InterruptHandler(VBLANK_POWER_SUBINTERRUPT, PspInterrupts.PSP_VBLANK_INT);
            this.idleInterrupt.enabled = true;
            this.idleInterrupt.onEnter = scePower.advanceIdle(this);
            this.context.display.vblank.add(scePower.onIdleVblank(this));
        }
        return this.idleSlots;
    }

    private onIdleVblank() {
        const interrupt = this.idleInterrupt!;
        const {interruptManager} = this.context;
        if (!this.idleSlots!.some(slot => slot.address)) {
            this.idleVblankUs = this.idleTime();
        } else if (!interruptManager.queue.includes(interrupt)) {
            interruptManager.queueHandler(interrupt);
        }
    }

    private advanceIdle() {
        const now = this.idleVblankUs = this.idleTime();
        const enabled = this.idleEnabled ?? DEFAULT_IDLE_ENABLED;
        for (const [index, slot] of this.idleSlots!.entries()) {
            if (!slot.address || !(enabled & (1 << index))) continue;
            if (this.context.battery.isAcSupplied && !(slot.attributes & IDLE_IGNORE_AC)) {
                slot.base = now;
                slot.reset = true;
            }

            let elapsed = now - slot.base;
            if (slot.reset) {
                slot.reset = false;
                if (slot.phase === IdlePhase.Counting) continue;
                slot.phase = IdlePhase.Counting;
                elapsed = 0;
            } else {
                if (slot.phase === IdlePhase.Expired || slot.due.high < 0 || elapsed < slot.due.number) continue;
                slot.phase = IdlePhase.Expired;
            }

            const handler = new InterruptHandler(index, PspInterrupts.PSP_VBLANK_INT);
            handler.address = slot.address;
            handler.argument = elapsed | 0;
            handler.prepare = scePower.prepareIdleCall({gp: slot.gp, common: slot.common});
            handler.enabled = true;
            // These callback calls belong to the VBlank interrupt already being serviced.
            this.context.interruptManager.queue.push(handler);
        }
    }

    setIdleCallback(slot: number, attributes: number, due: Integer64, address: number, common: number, gp: number) {
        if (slot < 0 || slot >= IDLE_SLOTS) return SceKernelErrors.ERROR_INVALID_INDEX;
        if (address && ((address & 3) || !this.context.memory.isValidRange(address, 4))) return SceKernelErrors.ERROR_PRIV_REQUIRED;
        const slots = this.getIdleSlots();
        if (address && slots[slot].address) return SceKernelErrors.ERROR_ALREADY;
        slots[slot] = {base: this.idleTime(), due, attributes, address, common, gp, reset: false, phase: IdlePhase.Registered};
        return 0;
    }

    @nativeFunction(0xEDC13FE5, 150)
    @I32 scePowerGetIdleTimer(@I32 slot: number, @U32 elapsed: number, @U32 due: number) {
        if (slot < 0 || slot >= IDLE_SLOTS) return SceKernelErrors.ERROR_INVALID_INDEX;
        const {memory} = this.context;
        if ((elapsed && !memory.isValidRange(elapsed, 8)) || (due && !memory.isValidRange(due, 8))) {
            return SceKernelErrors.ERROR_PRIV_REQUIRED;
        }
        const timer = this.getIdleSlots()[slot], now = this.idleTime();
        const time = Integer64.fromNumber(now - timer.base);
        if (elapsed) memory.getPointerStream(elapsed, 8)!.writeUInt64(time);
        if (due) memory.getPointerStream(due, 8)!.writeUInt64(Integer64.fromNumber(now).sub(timer.due));
        return time.low;
    }

    @nativeFunction(0x7F30B3B1, 150)
    @I32 scePowerIdleTimerEnable(@I32 slot: number) {
        if (slot < 0 || slot >= IDLE_SLOTS) return SceKernelErrors.ERROR_INVALID_INDEX;
        const enabled = this.idleEnabled ?? DEFAULT_IDLE_ENABLED;
        this.idleEnabled = enabled | (1 << slot);
        return (enabled >>> slot) & 1;
    }

    @nativeFunction(0x972CE941, 150)
    @I32 scePowerIdleTimerDisable(@I32 slot: number) {
        if (slot < 0 || slot >= IDLE_SLOTS) return SceKernelErrors.ERROR_INVALID_INDEX;
        const enabled = this.idleEnabled ?? DEFAULT_IDLE_ENABLED;
        // Firmware disables the selected slot and all lower slots.
        this.idleEnabled = enabled & (~1 << slot);
        return (enabled >>> slot) & 1;
    }

    @nativeFunction(0x23C31FFE, 150)
    @I32 scePowerVolatileMemLock(@THREAD thread: Thread, @I32 mode: number, @PTR address: Stream | null, @PTR size: Stream | null) {
        return this.context.memoryManager.volatileMemory.lock(thread, mode, address, size, true);
    }

    @nativeFunction(0xFA97A599, 150)
    @I32 scePowerVolatileMemTryLock(@THREAD thread: Thread, @I32 mode: number, @PTR address: Stream | null, @PTR size: Stream | null) {
        return this.context.memoryManager.volatileMemory.lock(thread, mode, address, size, false);
    }

    @nativeFunction(0xB3EDD801, 150)
    @I32 scePowerVolatileMemUnlock(@THREAD thread: Thread, @I32 mode: number) {
        return this.context.memoryManager.volatileMemory.unlock(thread, mode);
    }

    private pllMode = 1;
    private cpuSteps = MAX_DIVIDER_STEPS;
    private busFreq = BUS_FREQUENCIES[this.pllMode];
    // Keep the fixed user buffer in existing persistent save states.
    private readonly callbackSlots = new Int32Array(USER_CALLBACK_SLOTS);
    private kernelCallbackSlots?: Int32Array;
    private callbackStates?: Map<number, PowerCallbackState>;
    private holdForCallback?: boolean;
    private get pllFreq() { return PLL_FREQUENCIES[this.pllMode]; }

    private get cpuFreq() { return this.pllFreq * this.cpuSteps / MAX_DIVIDER_STEPS; }

    private setCpuFrequency(mhz: number) {
        // The firmware floors to the next lower divider step, with exact 222 and 333 MHz settings.
        this.cpuSteps = mhz === this.pllFreq ? MAX_DIVIDER_STEPS :
            Math.ceil(mhz * MAX_DIVIDER_STEPS / this.pllFreq) - 1;
        this.context.threadManager.clock.setCpuFrequency(this.cpuFreq);
    }

    @nativeFunction(0x04B7766E, 150)
    @nativeFunction(0x766CD857, 660)
    @I32 scePowerRegisterCallback(@I32 slotIndex: number, @I32 callbackId: number, @THREAD thread: Thread | null) {
        const kernel = thread?.isKernelMode ?? false;
        const error = this.checkCallbackSlot(slotIndex, kernel, -1);
        if (error) return error;
        const callback = this.context.callbackManager.get(callbackId);
        if (!callback) return SceKernelErrors.PSP_POWER_ERROR_INVALID_CB;
        if (!kernel && callback.owner.isKernelMode) return SceKernelErrors.ERROR_PRIV_REQUIRED;
        if (kernel && slotIndex === -1) return SceKernelErrors.ERROR_NOT_SUPPORTED;
        const index = slotIndex === -1 ? this.callbackSlots.indexOf(0) : slotIndex;
        if (index < 0) return SceKernelErrors.PSP_POWER_ERROR_SLOTS_FULL;
        if (this.callbackId(index)) return SceKernelErrors.PSP_POWER_ERROR_TAKEN_SLOT;
        this.setCallbackId(index, callbackId);
        const flags = this.batteryCallbackFlags();
        (this.callbackStates ??= new Map()).set(index, {mode: 0, pendingEvents: 0, notifiedFlags: flags});
        this.context.callbackManager.notify(callbackId, flags);
        return slotIndex === -1 ? index : 0;
    }

    private checkCallbackSlot(slot: number, kernel: boolean, first = 0) {
        if (slot < first || slot >= TOTAL_CALLBACK_SLOTS) return SceKernelErrors.PSP_POWER_ERROR_INVALID_SLOT;
        return !kernel && slot >= USER_CALLBACK_SLOTS ? SceKernelErrors.PSP_POWER_ERROR_PRIVATE_SLOT : 0;
    }

    private callbackId(slot: number) {
        if (slot < USER_CALLBACK_SLOTS) return this.callbackSlots[slot];
        return this.kernelCallbackSlots?.[slot - USER_CALLBACK_SLOTS] ?? 0;
    }

    private setCallbackId(slot: number, id: number) {
        if (slot < USER_CALLBACK_SLOTS) this.callbackSlots[slot] = id;
        else {
            const slots = this.kernelCallbackSlots ??= new Int32Array(TOTAL_CALLBACK_SLOTS - USER_CALLBACK_SLOTS);
            slots[slot - USER_CALLBACK_SLOTS] = id;
        }
    }

    private callbackState(slot: number) {
        const states = this.callbackStates ??= new Map<number, PowerCallbackState>();
        let state = states.get(slot);
        if (!state) states.set(slot, state = {mode: 0, pendingEvents: 0, notifiedFlags: 0});
        return state;
    }

    private batteryCallbackFlags() {
        const {battery} = this.context;
        let flags = (this.powerFlags ?? 0) | (battery.isAcSupplied ? PowerFlagsSet.AcPower : 0);
        if (this.holdForCallback ?? this.controllerHold) flags |= PowerFlagsSet.HoldSwitch;
        const availability = this.batteryAvailability;
        if (availability !== BatteryAvailability.Absent) flags |= PowerFlagsSet.BatteryExists;
        if (availability === BatteryAvailability.Available) {
            if (battery.isLowBattery) flags |= PowerFlagsSet.BatteryLow;
            flags |= battery.percent & PowerFlagsSet.BatteryPower;
        }
        return flags;
    }

    private get controllerHold() {
        return Boolean(this.context.controller.data.buttons & PspCtrlButtons.hold);
    }

    holdSwitchChanged(held: boolean) {
        this.holdForCallback = held;
        if (this.phase !== 'sleeping') this.notifyPowerChange();
    }

    batteryChanged(acChanged: boolean, wasPresent: boolean) {
        const {battery} = this.context;
        if (acChanged) {
            if (battery.isAcSupplied && this.chargingInhibitions > 0) battery.acChargingAllowed = false;
            this.updateUsbCharging();
        }
        const presenceChanged = wasPresent !== battery.isPresent;
        if (presenceChanged) {
            this.polledBatteryAvailability ??= wasPresent ? BatteryAvailability.Available : BatteryAvailability.Absent;
            this.cancelBatteryPoll ??= this.context.threadManager.clock.schedule(BATTERY_POLL_INTERVAL_US, scePower.pollBattery(this));
        }
        if (this.phase !== 'sleeping' && (acChanged || (!presenceChanged && this.batteryAvailability === BatteryAvailability.Available))) {
            this.notifyPowerChange();
        }
    }

    private get batteryAvailability() {
        return this.polledBatteryAvailability ?? (this.context.battery.isPresent ? BatteryAvailability.Available : BatteryAvailability.Absent);
    }

    private get batteryError() {
        const availability = this.batteryAvailability;
        if (availability === BatteryAvailability.Absent) return SceKernelErrors.PSP_POWER_ERROR_NO_BATTERY;
        if (availability === BatteryAvailability.Detecting) return SceKernelErrors.PSP_POWER_ERROR_DETECTING;
        return 0;
    }

    private pollBattery() {
        this.cancelBatteryPoll = undefined;
        const previous = this.batteryAvailability;
        if (!this.context.battery.isPresent) {
            this.polledBatteryAvailability = BatteryAvailability.Absent;
        } else if (previous === BatteryAvailability.Absent) {
            this.polledBatteryAvailability = BatteryAvailability.Detecting;
            this.cancelBatteryPoll = this.context.threadManager.clock.schedule(BATTERY_DETECTION_INTERVAL_US, scePower.pollBattery(this));
            return;
        } else {
            this.polledBatteryAvailability = BatteryAvailability.Available;
        }
        if (this.polledBatteryAvailability !== previous && this.phase !== 'sleeping') this.notifyPowerChange();
    }

    private notifyPowerChange(event = 0) {
        const flags = this.batteryCallbackFlags();
        const {callbackManager} = this.context;
        for (let slot = 0; slot < TOTAL_CALLBACK_SLOTS; slot++) {
            const id = this.callbackId(slot);
            if (!id) continue;
            const callback = callbackManager.get(id);
            if (!callback) continue;
            const state = this.callbackState(slot);
            if (!callback.count) state.pendingEvents = 0;
            state.pendingEvents |= event;
            state.notifiedFlags = flags | state.pendingEvents;
            callbackManager.notify(id, state.notifiedFlags);
        }
    }

    pressPowerSwitch() {
        if (this.phase === 'sleeping') {
            this.resumeFromSuspend();
            return;
        }
        if (this.phase || ((this.powerFlags ?? 0) & PowerFlagsSet.PowerSwitch)) return;
        this.powerFlags = PowerFlagsSet.PowerSwitch;
        this.notifySwitch(true);
        this.notifyPowerChange();
        this.switchRelease = this.context.threadManager.clock.schedule(POWER_SWITCH_PRESS_US, scePower.releaseSwitch(this));
    }

    resumeFromSuspend() {
        if (this.phase !== 'sleeping') return;
        this.resumeAfterWlanWake = undefined;
        this.phase = 'resuming';
        this.resumeCount = (this.resumeCount ?? 0) + 1;
        const vblankDelay = this.context.powerDevice?.resume() ?? RESUME_SETTLE_US;
        this.switchRelease?.();
        this.switchRelease = undefined;
        if (this.context.powerSwitchPressed) this.notifySwitch(false);
        // The firmware retains the sampled Hold flag on resume through SDK 6.00.
        this.holdForCallback = this.context.compiledSdkVersion <= 0x06000000 && this.controllerHold;
        this.powerFlags = PowerFlagsSet.Resuming;
        const locks = this.powerLocks ??= {user: 0, kernel: 0};
        this.lockWaiters?.cleanup();
        locks.user += this.lockWaiters?.entries.length ?? 0;
        this.lockWaiters?.finishAll(0, 0x7f);
        this.notifyPowerChange();
        this.context.threadManager.clock.schedule(this.systemEventWorker ? vblankDelay : RESUME_SETTLE_US, scePower.finishResume(this));
    }

    onWlanWake() {
        if (this.phase === 'sleeping') {
            this.resumeFromSuspend();
        } else if (this.phase !== 'resuming' && !this.softwareStandby && (this.softwareSuspend === true || this.hardwareSuspend)) {
            // The radio may signal an interrupt while the power worker is still preparing to sleep.
            this.resumeAfterWlanWake = true;
        }
    }

    private releaseSwitch() {
        this.switchRelease = undefined;
        this.powerFlags = (this.powerFlags ?? 0) & ~PowerFlagsSet.PowerSwitch;
        this.notifySwitch(false);
        this.notifyPowerChange();
        const mode = this.scePowerGetPowerSwMode();
        if (mode & POWER_SWITCH_CALLBACK) this.notifyPowerChange(PowerFlagsSet.SwitchSuspendRequested);
        if (!this.phase && (mode & POWER_SWITCH_TRANSITION)) {
            this.hardwareSuspend = true;
            this.scheduleSuspend();
        }
    }

    private notifySwitch(pressed: boolean) {
        this.context.powerSwitchPressed = pressed;
        const {moduleManager} = this.context;
        if (moduleManager.initializedModules.includes('sceSyscon_driver')) {
            moduleManager.getByName('sceSyscon_driver').getInstance(sceSyscon_driver)?.powerSwitchChanged(pressed);
        }
    }

    private scheduleSuspend(delay = SUSPEND_POLL_US) {
        if (this.workerScheduled || (this.phase && this.phase !== 'preparing') ||
                (!this.phase && (!this.scePowerIsRequest() || this.powerLocks?.user || this.powerLocks?.kernel))) return;
        this.workerScheduled = true;
        this.context.threadManager.clock.schedule(delay, scePower.runSuspend(this));
    }

    private runSuspend() {
        this.workerScheduled = false;
        if (!this.phase) {
            if (!this.scePowerIsRequest() || this.powerLocks?.user || this.powerLocks?.kernel) return;
            this.phase = 'preparing';
            this.standingBy = Boolean(this.softwareStandby);
            this.resumeImmediately = !this.standingBy && !this.hardwareSuspend && this.softwareSuspend === 'touchAndGo';
            if (!this.openSystemEvents() || !this.querySuspendHandlers()) {
                this.closeSystemEvents();
                this.phase = undefined;
                this.promotePowerRequests();
                this.requestWaiters?.finishAll(0, 0x7f);
                this.scheduleSuspend();
                return;
            }
            this.dispatchSystemPowerEvent(SUSPEND_EVENTS, 0x210, PowerEventName.Phase2);
            this.powerFlags = (this.powerFlags ?? 0) | this.preparingPowerFlag;
            this.notifyPowerChange();
            this.dispatchSystemPowerRange(SUSPEND_EVENTS, 0x20f, -1, PowerEventName.Phase2);
            this.sysconBeforeSuspend = this.sysconClock();
            if (this.systemEventWorker) {
                this.withInterruptsMasked(() => this.dispatchSystemPowerEvent(SUSPEND_EVENTS, 0x400, PowerEventName.Phase1));
            }
        } else if (this.openSystemEvents() && this.pollSuspendHandlers() &&
                !this.powerLocks?.kernel && !this.context.memoryManager.volatileMemory.inUse &&
                !this.suspendCallbacksPending()) {
            const device = this.context.powerDevice;
            if (this.standingBy ? device?.standby() : device?.suspend(!this.resumeImmediately)) {
                this.phase = this.standingBy ? 'off' : 'sleeping';
                if (!this.standingBy && (this.resumeImmediately || this.resumeAfterWlanWake)) this.resumeFromSuspend();
                return;
            }
        }
        this.scheduleSuspend();
    }

    private get preparingPowerFlag() { return this.standingBy ? PowerFlagsSet.StandBy : PowerFlagsSet.Suspending; }

    private promotePowerRequests() {
        this.hardwareSuspend = false;
        this.standingBy = false;
        this.resumeImmediately = false;
        this.resumeAfterWlanWake = undefined;
        this.softwareSuspend = this.nextSoftwareSuspend;
        this.softwareStandby = this.nextSoftwareStandby;
        this.nextSoftwareSuspend = false;
        this.nextSoftwareStandby = false;
    }

    private openSystemEvents() {
        if (this.systemEventWorker) return true;
        const {memory, memoryManager, moduleManager, threadManager} = this.context;
        if (!moduleManager.initializedModules.includes('sceSysEventForKernel')) return true;
        const events = moduleManager.getByName('sceSysEventForKernel').getInstance(sceSysEventForKernel)!;
        if (!events.sceKernelReferSysEventHandler()) return true;
        let worker: Thread;
        try {
            worker = threadManager.create('ScePowerSwitch', 0, 4, 0x1000, PspThreadAttributes.Kernel, memoryManager.kernelPartition);
        } catch (error) {
            if (error instanceof OutOfMemoryError) return false;
            throw error;
        }
        const payload = worker.stackPartition.high - POWER_EVENT_FRAME_SIZE;
        const resumeData = payload + 0x80;
        const wakeupCondition = payload + 0x130;
        try {
            const gameInfo = moduleManager.getByName('SysMemForKernel').getInstance(SysMemForKernel)!.sceKernelGetGameInfo();
            worker.state.SP = payload - 0x20;
            for (let offset = 0; offset < POWER_EVENT_FRAME_SIZE; offset += 4) memory.sw(payload + offset, 0);
            memory.sw(payload, 64);
            memory.sw(payload + 4, Number(this.standingBy));
            memory.sw(payload + 16, wakeupCondition);
            memory.sw(payload + 20, resumeData);
            memory.sw(payload + 0x40, 56);
            memory.sw(resumeData, 128);
            memory.sw(resumeData + 4, SysMemUserForUser.devkitVersion);
            memory.sw(resumeData + 52, gameInfo);
            const init = moduleManager.getByName('InitForKernel').getInstance(InitForKernel)!;
            memory.sw(resumeData + 68, init.sceKernelInitParamSfo(resumeData + 72));
            memory.sw(wakeupCondition, this.wakeupCondition ?? DEFAULT_WAKEUP_CONDITION);
            for (const [index, name] of POWER_EVENT_NAMES.entries()) {
                const address = payload + POWER_EVENT_NAME_OFFSET + index * POWER_EVENT_NAME_STRIDE;
                for (let offset = 0; offset < name.length; offset++) memory.sb(address + offset, name.charCodeAt(offset));
            }
        } catch (error) {
            worker.delete();
            throw error;
        }
        this.systemEventWorker = worker;
        return true;
    }

    private closeSystemEvents() {
        this.systemEventWorker?.delete();
        this.systemEventWorker = undefined;
        this.sysconBeforeSuspend = undefined;
        this.resumeEventsStarted = undefined;
    }

    private withInterruptsMasked<T>(run: () => T) {
        const {interruptManager} = this.context;
        const flags = interruptManager.suspend();
        try { return run(); }
        finally { interruptManager.resume(flags); }
    }

    private dispatchSystemPowerEvent(mask: number, event: number, name: PowerEventName, poll = false) {
        const worker = this.systemEventWorker;
        if (!worker) return 0;
        const {memory, moduleManager} = this.context;
        const base = worker.stackPartition.high - POWER_EVENT_FRAME_SIZE;
        const result = poll ? base + 0x134 : 0;
        const stoppedAt = poll ? base + 0x138 : 0;
        if (poll) {
            memory.sw(result, 0);
            memory.sw(stoppedAt, 0);
        }
        const events = moduleManager.getByName('sceSysEventForKernel').getInstance(sceSysEventForKernel)!;
        return events.sceKernelSysEventDispatch(worker.state, mask, event, base + POWER_EVENT_NAME_OFFSET + name * POWER_EVENT_NAME_STRIDE,
            mask === SUSPEND_EVENTS ? base : base + 0x40, result, Number(poll), stoppedAt);
    }

    private dispatchSystemPowerRange(mask: number, first: number, step: 1 | -1, name: PowerEventName) {
        if (!this.systemEventWorker) return;
        for (let index = 0; index < 16; index++) this.dispatchSystemPowerEvent(mask, first + step * index, name);
    }

    private querySuspendHandlers() {
        if (!this.systemEventWorker) return true;
        return this.withInterruptsMasked(() => {
            const approved = this.dispatchSystemPowerEvent(SUSPEND_EVENTS, SUSPEND_QUERY, PowerEventName.Query, true) >= 0;
            this.dispatchSystemPowerEvent(SUSPEND_EVENTS, approved ? SUSPEND_START : SUSPEND_CANCELED, PowerEventName.Query);
            return approved;
        });
    }

    private pollSuspendHandlers() {
        if (!this.systemEventWorker) return true;
        this.dispatchSystemPowerEvent(SUSPEND_EVENTS, 0x401, PowerEventName.Phase1);
        return this.withInterruptsMasked(() => this.dispatchSystemPowerEvent(SUSPEND_EVENTS, 0x402, PowerEventName.Phase1, true) >= 0);
    }

    freezeSystemEvents() {
        if (!this.systemEventWorker) return;
        const {memory, threadManager} = this.context;
        const payload = this.systemEventWorker.stackPartition.high - POWER_EVENT_FRAME_SIZE;
        const time = Integer64.fromNumber(Math.floor(threadManager.clock.microseconds));
        memory.sw(payload + 8, time.low);
        memory.sw(payload + 12, time.high);
        memory.sw(payload + 0xa0, time.low);
        memory.sw(payload + 0xa4, time.high);
        this.withInterruptsMasked(() => this.dispatchSystemPowerEvent(SUSPEND_EVENTS, 0x1000, PowerEventName.Freeze));
    }

    suspendSystemEventsPhase0() {
        if (!this.systemEventWorker) return;
        this.withInterruptsMasked(() => this.dispatchSystemPowerRange(SUSPEND_EVENTS, 0x400f, -1, PowerEventName.Phase0));
    }

    private sysconClock() {
        return Math.floor(this.context.rtc.getCurrentUnixMicroseconds() / SYSCON_CLOCK_PERIOD_US) >>> 0;
    }

    resumeSystemEventsPhase0() {
        if (!this.systemEventWorker) return;
        const {memory} = this.context;
        const payload = this.systemEventWorker.stackPartition.high - POWER_EVENT_FRAME_SIZE;
        const resume = payload + 0x40;
        const now = this.sysconClock();
        const elapsed = ((now - (this.sysconBeforeSuspend ?? now)) >>> 0) * SYSCON_CLOCK_PERIOD_US;
        const duration = Integer64.fromNumber(elapsed);
        memory.sw(resume + 8, memory.lwu(payload + 8));
        memory.sw(resume + 12, memory.lwu(payload + 12));
        memory.sw(resume + 16, duration.low);
        memory.sw(resume + 20, duration.high);
        this.withInterruptsMasked(() => this.dispatchSystemPowerRange(RESUME_EVENTS, 0x10000, 1, PowerEventName.Phase0));
    }

    private pollResumeHandlers() {
        if (!this.systemEventWorker) return true;
        if (!this.resumeEventsStarted) {
            this.resumeEventsStarted = true;
            this.withInterruptsMasked(() => this.dispatchSystemPowerEvent(RESUME_EVENTS, 0x40000, PowerEventName.Melt));
            this.dispatchSystemPowerEvent(RESUME_EVENTS, 0x100000, PowerEventName.Phase1);
        }
        this.dispatchSystemPowerEvent(RESUME_EVENTS, 0x100001, PowerEventName.Phase1);
        return this.dispatchSystemPowerEvent(RESUME_EVENTS, 0x100002, PowerEventName.Phase1, true) >= 0;
    }

    private suspendCallbacksPending() {
        for (const [slot, state] of this.callbackStates ?? []) {
            if (state.mode && (state.notifiedFlags & this.preparingPowerFlag) &&
                this.context.callbackManager.get(this.callbackId(slot))?.count) return true;
        }
        return false;
    }

    private finishResume() {
        if (!this.pollResumeHandlers()) {
            this.context.threadManager.clock.schedule(RESUME_SETTLE_US, scePower.finishResume(this));
            return;
        }
        this.dispatchSystemPowerEvent(RESUME_EVENTS, 0x400000, PowerEventName.Completed);
        this.closeSystemEvents();
        const waiters = this.requestWaiters;
        this.requestWaiters = this.nextRequestWaiters;
        this.nextRequestWaiters = undefined;
        this.phase = undefined;
        this.promotePowerRequests();
        this.powerFlags = 0;
        this.scePowerTick(0);
        this.notifyPowerChange(PowerFlagsSet.ResumeComplete);
        waiters?.finishAll(0, 0x7f);
        this.scheduleSuspend();
    }

    @nativeFunction(0x0CD21B1F, 150)
    @I32 scePowerSetPowerSwMode(@U32 mode: number) {
        this.switchMode = mode & (POWER_SWITCH_CALLBACK | POWER_SWITCH_TRANSITION);
        return 0;
    }

    @nativeFunction(0x165CE085, 150)
    @I32 scePowerGetPowerSwMode() { return this.switchMode ?? POWER_SWITCH_TRANSITION; }

    @nativeFunction(0x0074EF9B, 150)
    @I32 scePowerGetResumeCount() { return this.resumeCount ?? 0; }

    @nativeFunction(0xAC32C9CC, 150)
    @I32 scePowerRequestSuspend() { return this.requestSoftwareSuspend(true); }

    @nativeFunction(0x2875994B, 150)
    @I32 scePowerRequestSuspendTouchAndGo() { return this.requestSoftwareSuspend('touchAndGo'); }

    private requestSoftwareSuspend(request: true | 'touchAndGo') {
        if (!this.context.powerDevice) return SceKernelErrors.ERROR_NOT_SUPPORTED;
        const differentSuspend = this.phase === 'preparing' && !this.standingBy && this.resumeImmediately !== (request === 'touchAndGo');
        if (this.phase === 'resuming' || differentSuspend) {
            if (this.nextSoftwareSuspend !== true) this.nextSoftwareSuspend = request;
        } else {
            if (this.softwareSuspend !== true) this.softwareSuspend = request;
            this.scheduleSuspend();
        }
        return 0;
    }

    setWakeupCondition(condition: number) { this.wakeupCondition = condition; }

    @nativeFunction(0x2B7C7CF4, 150)
    @I32 scePowerRequestStandby() {
        if (!this.context.powerDevice) return SceKernelErrors.ERROR_NOT_SUPPORTED;
        if (this.phase && !this.standingBy) this.nextSoftwareStandby = true;
        else {
            this.softwareStandby = true;
            this.scheduleSuspend();
        }
        return 0;
    }

    @nativeFunction(0x7FA406DD, 150)
    @I32 scePowerIsRequest() {
        return Number(Boolean(this.softwareSuspend || this.softwareStandby || this.hardwareSuspend || this.nextSoftwareSuspend || this.nextSoftwareStandby));
    }

    @nativeFunction(0xDB62C9CF, 150)
    @I32 scePowerCancelRequest() {
        const wasRequested = this.hardwareSuspend;
        this.hardwareSuspend = false;
        return wasRequested ? HARDWARE_REQUEST_SUSPEND : 0;
    }

    @nativeFunction(0x3951AF53, 150, {disableInsideInterrupt: true})
    @I32 scePowerWaitRequestCompletion(@THREAD thread: Thread) {
        const next = this.phase === 'resuming';
        const requested = next ? this.nextSoftwareSuspend || this.nextSoftwareStandby : this.softwareSuspend || this.softwareStandby;
        if (!requested) return 0;
        if (!thread.state.IC || !thread.manager.dispatchEnabled) return SceKernelErrors.ERROR_KERNEL_WAIT_CAN_NOT_WAIT;
        const queue = next ? this.nextRequestWaiters ??= new KernelWaitQueue<void>(this, 'scePowerWaitRequestCompletion')
            : this.requestWaiters ??= new KernelWaitQueue<void>(this, 'scePowerWaitRequestCompletion');
        return queue.wait(thread, undefined, null, AcceptCallbacks.NO);
    }

    @nativeFunction(0xDB9D28DD, 150)
    @nativeFunction(0x315B8CB6, 660)
    @nativeFunction(0xDFA8BAF8, 150)
    @I32 scePowerUnregisterCallback(@I32 slotIndex: number, @THREAD thread: Thread | null) {
        const error = this.checkCallbackSlot(slotIndex, thread?.isKernelMode ?? false);
        if (error) return error;
        if (!this.callbackId(slotIndex)) return SceKernelErrors.PSP_POWER_ERROR_EMPTY_SLOT;
        this.setCallbackId(slotIndex, 0);
        this.callbackStates?.delete(slotIndex);
        return 0;
    }

    @nativeFunction(0xA9D22232, 150)
    @I32 scePowerSetCallbackMode(@I32 slot: number, @I32 mode: number, @THREAD thread: Thread | null) {
        const error = this.checkCallbackSlot(slot, thread?.isKernelMode ?? false);
        if (error) return error;
        if (!this.callbackId(slot)) return SceKernelErrors.PSP_POWER_ERROR_EMPTY_SLOT;
        this.callbackState(slot).mode = mode;
        return 0;
    }

    @nativeFunction(0xBAFA3DF0, 150)
    @I32 scePowerGetCallbackMode(@I32 slot: number, @U32 output: number, @THREAD thread: Thread | null) {
        const {memory} = this.context;
        const kernel = thread?.isKernelMode ?? false;
        if (output && ((output & 3) || (!kernel && output >= 0x80000000) || !memory.isValidRange(output, 4))) {
            return SceKernelErrors.ERROR_PRIV_REQUIRED;
        }
        const error = this.checkCallbackSlot(slot, kernel);
        if (error) return error;
        if (!this.callbackId(slot)) return SceKernelErrors.PSP_POWER_ERROR_EMPTY_SLOT;
        if (output) memory.sw(output, this.callbackStates?.get(slot)?.mode ?? 0);
        return 0;
    }

    private setClockFrequency(thread: Thread, pllFreq: number, cpuFreq: number, busFreq: number) {
        if (pllFreq < 19 || pllFreq > 333 || cpuFreq < 1 || cpuFreq > pllFreq || busFreq < 1 || busFreq > 166) {
            return SceKernelErrors.ERROR_INVALID_VALUE;
        }
        const oldMode = this.pllMode;
        this.pllMode = PLL_FREQUENCIES.findIndex(frequency => pllFreq <= frequency);
        if (oldMode !== this.pllMode) this.busFreq = BUS_FREQUENCIES[this.pllMode];
        this.setCpuFrequency(cpuFreq);
        const difference = Math.abs(oldMode - this.pllMode);
        if (difference === 0) return 0;
        this.context.mediaEngine?.setPllFrequency(this.pllFreq);
        const delay = difference === 1 ? PLL_TRANSITION_DELAYS[Math.min(oldMode, this.pllMode)] : 150000;
        return thread.delay(delay, AcceptCallbacks.NO);
    }

	@nativeFunction(0x737486F2, 150)
    @I32 scePowerSetClockFrequency(@THREAD thread: Thread, @I32 pllFreq: number, @I32 cpuFreq: number, @I32 busFreq: number) {
		return this.setClockFrequency(thread, pllFreq, cpuFreq, busFreq);
	}

	@nativeFunction(0xEBD177D6, 150)
    @I32 scePowerSetClockFrequency2(@THREAD thread: Thread, @I32 pllFreq: number, @I32 cpuFreq: number, @I32 busFreq: number) {
		return this.setClockFrequency(thread, pllFreq, cpuFreq, busFreq);
	}

	@nativeFunction(0x469989AD, 150)
    @I32 scePowerSetClockFrequency3(@THREAD thread: Thread, @I32 pllFreq: number, @I32 cpuFreq: number, @I32 busFreq: number) {
		return this.setClockFrequency(thread, pllFreq, cpuFreq, busFreq);
	}
	

	@nativeFunction(0xFEE03A2F, 150)
    @I32 scePowerGetCpuClockFrequency() { return this.cpuFreq; }
	@nativeFunction(0xFDB5BFE9, 150)
    @I32 scePowerGetCpuClockFrequencyInt() { return this.cpuFreq; }
	@nativeFunction(0xB1A52C83, 150)
    @F32 scePowerGetCpuClockFrequencyFloat() {
        return Math.fround(Math.fround(Math.fround(this.pllFreq) * this.cpuSteps) / MAX_DIVIDER_STEPS);
    }

	@nativeFunction(0x478FE6F5, 150)
    @I32 scePowerGetBusClockFrequency() { return this.busFreq; }
	@nativeFunction(0xBD681969, 150)
    @I32 scePowerGetBusClockFrequencyInt() { return this.busFreq; }
	@nativeFunction(0x9BADB3EB, 150)
    @F32 scePowerGetBusClockFrequencyFloat() { return this.busFreq; }

	@nativeFunction(0x34F9C463, 150)
    @I32 scePowerGetPllClockFrequencyInt() { return this.pllFreq; }
	@nativeFunction(0xEA382A27, 150)
    @F32 scePowerGetPllClockFrequencyFloat() { return this.pllFreq; }

	@nativeFunction(0xB8D7B3FB, 150)
    @I32 scePowerSetBusClockFrequency(@I32 busFreq: number) {
        if (busFreq < 1 || busFreq > 111) return SceKernelErrors.ERROR_INVALID_VALUE;
        this.busFreq = BUS_FREQUENCIES_DIRECT[this.pllMode];
        return 0;
    }

	@nativeFunction(0x843FBF43, 150)
    @I32 scePowerSetCpuClockFrequency(@I32 cpuFreq: number) {
        if (cpuFreq < 1 || cpuFreq > this.pllFreq) return SceKernelErrors.ERROR_INVALID_VALUE;
        this.setCpuFrequency(cpuFreq);
        return 0;
    }

    @nativeFunction(0xA85880D0, 630)
    @I32 scePowerCheckWlanCoexistenceClock() {
        return Number(this.context.memory.mainRamSize > Memory.STANDARD_RAM_SIZE);
    }

    @nativeFunction(0x442BFBAC, 150)
    @I32 scePowerGetBacklightMaximum() { return 4; }

    @nativeFunction(0xFD18A0FF, 150)
    @I32 scePowerGetBatteryFullCapacity() { return this.batteryError || Battery.capacityMAh; }

    @nativeFunction(0x94F5A53F, 150)
    @I32 scePowerGetBatteryRemainCapacity() {
        return this.batteryError || Math.floor(this.context.battery.percent * Battery.capacityMAh / 100);
    }

    @nativeFunction(0xB999184C, 150)
    @I32 scePowerGetLowBatteryCapacity() { return Battery.lowPercent * Battery.capacityMAh / 100; }

    @nativeFunction(0xE8E4E204, 150)
    @I32 scePowerGetForceSuspendCapacity() { return Battery.suspendPercent * Battery.capacityMAh / 100; }

    @nativeFunction(0x78A1A796, 150)
    @I32 scePowerIsSuspendRequired() {
        const {battery} = this.context;
        return Number(!battery.isAcSupplied && this.batteryAvailability === BatteryAvailability.Available && battery.percent <= Battery.suspendPercent);
    }

    @nativeFunction(0x2085D15D, 150)
    @I32 scePowerGetBatteryLifePercent() { return this.batteryError || this.context.battery.percent; }
	
	@nativeFunction(0x87440F5E, 150)
    @I32 scePowerIsPowerOnline() { return Number(this.context.battery.isAcSupplied); }
	
	@nativeFunction(0x0AFD0D8B, 150)
    @I32 scePowerIsBatteryExist() { return Number(this.batteryAvailability !== BatteryAvailability.Absent); }
	
	@nativeFunction(0xD3075926, 150)
    @I32 scePowerIsLowBattery() {
        return Number(this.batteryAvailability === BatteryAvailability.Available && this.context.battery.isLowBattery);
    }
	
	@nativeFunction(0x1E490401, 150)
    @I32 scePowerIsBatteryCharging() {
        const status = this.scePowerGetBatteryChargingStatus();
        if (status > 0x7FFFFFFF) return status;
        return Number(status === SYSCON_BATTERY_CHARGING || status === ChargingEnum.Charging);
    }
	
	// in minutes
	@nativeFunction(0x8EFB3FA2, 150)
    @I32 scePowerGetBatteryLifeTime() {
        const {battery} = this.context;
        if (battery.isAcSupplied) return 0;
        return this.batteryError || ((battery.lifetime / 60) | 0);
    }
	
	@nativeFunction(0x483CE86B, 150)
    @I32 scePowerGetBatteryVolt() { return this.batteryError || 4135; }
	@nativeFunction(0x28E12023, 150)
    @I32 scePowerGetBatteryTemp() { return this.batteryError || 28; }

    @nativeFunction(0x27F3292C, 150)
    @I32 scePowerBatteryUpdateInfo() {
        if (this.batteryAvailability !== BatteryAvailability.Detecting || !this.context.battery.isPresent) {
            this.cancelBatteryPoll?.();
            this.cancelBatteryPoll = this.context.threadManager.clock.schedule(0, scePower.pollBattery(this));
        }
        return 0;
    }

    changePowerLock(type: number, owner: PowerLockOwner, adjustment: 1 | -1, thread?: Thread) {
        // The firmware's kernel unlock ignores the type, unlike its user wrapper.
        if (type !== 0 && (owner === 'user' || adjustment === 1)) return SceKernelErrors.ERROR_INVALID_MODE;
        if (adjustment === 1 && owner === 'user' && this.phase === 'preparing') {
            if (thread?.state.insideInterrupt) return SceKernelErrors.ERROR_KERNEL_CANNOT_BE_CALLED_FROM_INTERRUPT;
            if (!thread?.state.IC || !thread.manager.dispatchEnabled) return SceKernelErrors.ERROR_KERNEL_WAIT_CAN_NOT_WAIT;
            return (this.lockWaiters ??= new KernelWaitQueue(this, 'scePowerLock')).wait(thread, undefined, null, AcceptCallbacks.NO);
        }
        const locks = this.powerLocks ??= {user: 0, kernel: 0};
        locks[owner] = Math.max(0, locks[owner] + adjustment);
        if (adjustment === -1) this.scheduleSuspend();
        return adjustment === 1 ? 0 : locks[owner];
    }

    @nativeFunction(0xD6D016EF, 150)
    @I32 scePowerLock(@I32 type: number, @THREAD thread?: Thread) { return this.changePowerLock(type, 'user', 1, thread); }

    @nativeFunction(0xCA3D34C1, 150)
    @I32 scePowerUnlock(@I32 type: number) { return this.changePowerLock(type, 'user', -1); }

    @nativeFunction(0xEFD3C963, 150)
    @I32 scePowerTick(@U32 type: number) {
        for (const [index, slot] of this.getIdleSlots().entries()) {
            if ((type !== 0 && !(type & (1 << index))) || slot.reset || (slot.attributes & IDLE_IGNORE_TICK)) continue;
            slot.base = this.idleVblankUs;
            slot.reset = true;
        }
        return 0;
    }

    forbidBatteryCharging() {
        const active = this.chargingInhibitions ?? 0;
        if (active === 0) {
            this.cancelPermitCharging?.();
            this.cancelPermitCharging = undefined;
            this.context.battery.acChargingAllowed = false;
        }
        this.chargingInhibitions = active + 1;
        return 0;
    }

    permitBatteryCharging() {
        if (this.chargingInhibitions > 0 && --this.chargingInhibitions === 0) {
            this.cancelPermitCharging = this.context.threadManager.clock.schedule(PERMIT_CHARGING_DELAY_US, scePower.permitCharging(this));
        }
        return 0;
    }

    private get isUsbChargingEnabled() {
        return this.usbChargingEnabled ?? Boolean(this.context.usb?.chargingRequested);
    }

    private get usbChargingSupplyAvailable() {
        const {usb, usbHostConnection} = this.context;
        const forSession = this.usbChargingForSession ?? Boolean(usb?.chargingRequested);
        return usbHostConnection.powered && (!forSession || Boolean(usb?.chargingSessionActive));
    }

    setUsbChargingEnabled(enabled: boolean, forSession = false) {
        if (!pspModelForMemory(this.context.memory).usbChargingSupported) return SceKernelErrors.ERROR_NOT_SUPPORTED;
        if (enabled && this.phase === 'sleeping') return 0;
        const wasEnabled = this.isUsbChargingEnabled;
        if (wasEnabled !== enabled || (enabled && forSession)) {
            this.usbChargingEnabled = enabled;
            this.usbChargingForSession = enabled && forSession;
            this.context.battery.usbChargingAllowed = enabled;
            if (!enabled) this.usbChargingSupplyLost = false;
        }
        this.updateUsbCharging();
        if (!enabled && !forSession) this.scePowerBatteryUpdateInfo();
        return enabled ? Number(wasEnabled) : 0;
    }

    updateUsbCharging() {
        if (!pspModelForMemory(this.context.memory).usbChargingSupported) return;
        const {battery} = this.context;
        const supplied = this.usbChargingSupplyAvailable;
        const enabled = this.isUsbChargingEnabled;
        battery.usbPower = !battery.isAcSupplied && supplied && (battery.usbChargingAllowed ?? enabled);
        if (battery.isAcSupplied) this.usbChargingSupplyLost = false;
        if (enabled && !supplied && !battery.isAcSupplied) {
            this.cancelUsbChargingCheck ??= this.context.threadManager.clock.schedule(USB_CHARGING_SUPPLY_TIMEOUT_US,
                scePower.checkUsbChargingSupply(this));
        } else {
            this.cancelUsbChargingCheck?.();
            this.cancelUsbChargingCheck = undefined;
        }
    }

    private checkUsbChargingSupply() {
        this.cancelUsbChargingCheck = undefined;
        if (this.isUsbChargingEnabled && !this.context.battery.isAcSupplied && !this.usbChargingSupplyAvailable) {
            this.usbChargingEnabled = false;
            this.usbChargingSupplyLost = true;
            this.context.battery.usbChargingAllowed = false;
        }
        this.updateUsbCharging();
    }

	@nativeFunction(0xB4432BC8, 150)
    @I32 scePowerGetBatteryChargingStatus() {
        const {battery} = this.context;
        const error = this.batteryError;
        if (error !== 0) return error;
        if (!battery.isAcSupplied) {
            if (this.usbChargingSupplyLost) return USB_CHARGING_SUPPLY_LOST;
            return this.isUsbChargingEnabled ? battery.chargingType : 0;
        }
        if (this.chargingInhibitions > 0) return AC_CHARGING_FORBIDDEN;
        return battery.isChargingOnAc ? SYSCON_BATTERY_CHARGING : 0;
    }
}

export class scePower_driver {
    constructor(private context: EmulatorContext) { }

    private get power() { return this.context.moduleManager.getByName('scePower').getInstance(scePower)!; }

    @nativeFunction(0x29E23416, 660)
    @I32 scePowerSetCallbackMode(@I32 slot: number, @I32 mode: number, @THREAD thread: Thread | null) {
        return this.power.scePowerSetCallbackMode(slot, mode, thread);
    }

    @nativeFunction(0x17EEA285, 660)
    @I32 scePowerGetCallbackMode(@I32 slot: number, @U32 output: number, @THREAD thread: Thread | null) {
        return this.power.scePowerGetCallbackMode(slot, output, thread);
    }

    @nativeFunction(0x73785D34, 660)
    @I32 scePowerSetPowerSwMode(@U32 mode: number) { return this.power.scePowerSetPowerSwMode(mode); }

    @nativeFunction(0xE11CDFFA, 660)
    @I32 scePowerGetPowerSwMode() { return this.power.scePowerGetPowerSwMode(); }

    @nativeFunction(0xB45C9066, 660)
    @I32 scePowerGetResumeCount() { return this.power.scePowerGetResumeCount(); }

    @nativeFunction(0x5C1333B7, 660)
    @I32 scePowerRequestSuspend() { return this.power.scePowerRequestSuspend(); }

    @nativeFunction(0xD1FFF513, 660)
    @I32 scePowerRequestSuspendTouchAndGo() { return this.power.scePowerRequestSuspendTouchAndGo(); }

    @nativeFunction(0x9B44CFD9, 660)
    @I32 scePowerRequestStandby() { return this.power.scePowerRequestStandby(); }

    @nativeFunction(0x566B8353, 660)
    @I32 scePowerIsRequest() { return this.power.scePowerIsRequest(); }

    @nativeFunction(0xDB62C9CF, 660)
    @I32 scePowerCancelRequest() { return this.power.scePowerCancelRequest(); }

    @nativeFunction(0x3300D85A, 660, {disableInsideInterrupt: true})
    @I32 scePowerWaitRequestCompletion(@THREAD thread: Thread) { return this.power.scePowerWaitRequestCompletion(thread); }

    @nativeFunction(0x6CF50928, 150)
    @I32 scePowerLockForKernel(@I32 type: number) { return this.power.changePowerLock(type, 'kernel', 1); }

    @nativeFunction(0xC3024FE6, 150)
    @I32 scePowerUnlockForKernel(@I32 type: number) { return this.power.changePowerLock(type, 'kernel', -1); }

    @nativeFunction(0x67492C52, 150)
    @I32 scePowerGetBatteryChargingStatus() { return this.power.scePowerGetBatteryChargingStatus(); }

    @nativeFunction(0x0DA940D2, 660)
    @I32 scePowerBatteryUpdateInfo() { return this.power.scePowerBatteryUpdateInfo(); }

    @nativeFunction(0x8C873AA7, 660)
    @I32 scePowerIsBatteryExist() { return this.power.scePowerIsBatteryExist(); }

    @nativeFunction(0x7A9EA6DE, 660)
    @I32 scePowerIsBatteryCharging() { return this.power.scePowerIsBatteryCharging(); }

    @nativeFunction(0xFA651CE1, 660)
    @I32 scePowerIsLowBattery() { return this.power.scePowerIsLowBattery(); }

    @nativeFunction(0x88C79735, 660)
    @I32 scePowerIsSuspendRequired() { return this.power.scePowerIsSuspendRequired(); }

    @nativeFunction(0x872F4ECE, 660)
    @I32 scePowerIsPowerOnline() { return this.power.scePowerIsPowerOnline(); }

    @nativeFunction(0x31AEA94C, 660)
    @I32 scePowerGetBatteryLifePercent() { return this.power.scePowerGetBatteryLifePercent(); }

    @nativeFunction(0xC79F9157, 660)
    @I32 scePowerGetBatteryLifeTime() { return this.power.scePowerGetBatteryLifeTime(); }

    @nativeFunction(0x003B1E03, 660)
    @I32 scePowerGetBatteryFullCapacity() { return this.power.scePowerGetBatteryFullCapacity(); }

    @nativeFunction(0x41ADFF48, 660)
    @I32 scePowerGetBatteryRemainCapacity() { return this.power.scePowerGetBatteryRemainCapacity(); }

    @nativeFunction(0xF7DE0E81, 660)
    @I32 scePowerGetBatteryVolt() { return this.power.scePowerGetBatteryVolt(); }

    @nativeFunction(0x40870DAC, 660)
    @I32 scePowerGetBatteryTemp() { return this.power.scePowerGetBatteryTemp(); }

    @nativeFunction(0x166922EC, 100)
    @nativeFunction(0x10CE273F, 660)
    @I32 scePowerBatteryForbidCharging() { return this.power.forbidBatteryCharging(); }

    @nativeFunction(0xDD3D4DAC, 100)
    @nativeFunction(0xEF751B4A, 660)
    @I32 scePowerBatteryPermitCharging() { return this.power.permitBatteryCharging(); }

    @nativeFunction(0x5F5006D2, 660)
    @I32 scePowerGetUsbChargingCapability() { return Number(pspModelForMemory(this.context.memory).usbChargingSupported); }

    @nativeFunction(0x733F973B, 360)
    @nativeFunction(0x72D1B53A, 660)
    @I32 scePowerBatteryEnableUsbCharging() { return this.power.setUsbChargingEnabled(true); }

    @nativeFunction(0x90285886, 360)
    @nativeFunction(0x7EAA4247, 660)
    @I32 scePowerBatteryDisableUsbCharging() { return this.power.setUsbChargingEnabled(false); }

    @nativeFunction(0xF535D928, 100)
    @nativeFunction(0xBA566CD0, 660)
    @I32 scePowerSetWakeupCondition(@U32 condition: number) {
        this.power.setWakeupCondition(condition);
        return 0;
    }

    @nativeFunction(0x1BA2FCAE, 150)
    @I32 scePowerSetIdleCallback(@CPUSTATE state: CpuState, @I32 slot: number, @U32 attr: number, @I64 due: Integer64,
        @U32 address: number, @U32 common: number) {
        return this.power.setIdleCallback(slot, attr, due, address, common, state.GP);
    }

    @nativeFunction(0xDF336CDE, 150)
    @I32 scePowerGetIdleTimer(@I32 slot: number, @U32 elapsed: number, @U32 due: number) {
        return this.power.scePowerGetIdleTimer(slot, elapsed, due);
    }

    @nativeFunction(0x1E3B1FAE, 150)
    @I32 scePowerIdleTimerEnable(@I32 slot: number) { return this.power.scePowerIdleTimerEnable(slot); }

    @nativeFunction(0x961A06A5, 150)
    @I32 scePowerIdleTimerDisable(@I32 slot: number) { return this.power.scePowerIdleTimerDisable(slot); }

    @nativeFunction(0x0EFEE60E, 150)
    @I32 scePowerTick(@U32 type: number) { return this.power.scePowerTick(type); }
}


enum PowerFlagsSet {
	PowerSwitch = 0x80000000, // PSP_POWER_CB_POWER_SWITCH - Indicates the power switch it pushed, putting the unit into suspend mode
    SwitchSuspendRequested = 0x20000000,
	HoldSwitch = 0x40000000, // PSP_POWER_CB_HOLD_SWITCH - Indicates the hold switch is on
	StandBy = 0x00080000, // PSP_POWER_CB_STANDBY - Indicates that the PSP is powering off.
	ResumeComplete = 0x00040000, // PSP_POWER_CB_RESUME_COMPLETE - Indicates the resume process has been completed (only seems to be triggered when another event happens)
	Resuming = 0x00020000, // PSP_POWER_CB_RESUMING - Indicates the unit is resuming from suspend mode
	Suspending = 0x00010000, // PSP_POWER_CB_SUSPENDING - Indicates the unit is suspending, seems to occur due to inactivity
	AcPower = 0x00001000, // PSP_POWER_CB_AC_POWER - Indicates the unit is plugged into an AC outlet
	BatteryLow = 0x00000100, // PSP_POWER_CB_BATTERY_LOW - Indicates the battery charge level is low
	BatteryExists = 0x00000080, // PSP_POWER_CB_BATTERY_EXIST - Indicates there is a battery present in the unit
	BatteryPower = 0x0000007F, // PSP_POWER_CB_BATTPOWER - Unknown
}
