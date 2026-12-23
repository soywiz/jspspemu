import { SceKernelErrors } from '../SceKernelErrors';
import {EmulatorContext} from "../../emu/context";
import {Battery} from "../../core/battery";
import {Memory} from "../../core/memory";
import {Stream} from "../../global/stream";
import {AcceptCallbacks} from "../../global/utils";
import {Thread} from "../manager/thread";
import {F32, I32, nativeFunction, PTR, THREAD} from "../utils";

const PLL_FREQUENCIES = [190.285721, 222, 266.399994, 333];
const BUS_FREQUENCIES = [95.142860, 111, 133.199997, 166.5];
const BUS_FREQUENCIES_DIRECT = [94.956673, 111, 132.939331, 165.848343];
const PLL_TRANSITION_DELAYS = [15700, 150000, 16600];
const MAX_DIVIDER_STEPS = 511;
const USER_CALLBACK_SLOTS = 16;
const TOTAL_CALLBACK_SLOTS = 32;

export class scePower {
    constructor(private context: EmulatorContext) { }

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
    private readonly callbackSlots = new Int32Array(USER_CALLBACK_SLOTS);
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
    @I32 scePowerRegisterCallback(@I32 slotIndex: number, @I32 callbackId: number) {
        if (slotIndex < -1 || slotIndex >= TOTAL_CALLBACK_SLOTS) return SceKernelErrors.PSP_POWER_ERROR_INVALID_SLOT;
        if (slotIndex >= USER_CALLBACK_SLOTS) return SceKernelErrors.PSP_POWER_ERROR_PRIVATE_SLOT;
        if (!this.context.callbackManager.get(callbackId)) return SceKernelErrors.PSP_POWER_ERROR_INVALID_CB;
        const index = slotIndex === -1 ? this.callbackSlots.indexOf(0) : slotIndex;
        if (index < 0) return SceKernelErrors.PSP_POWER_ERROR_SLOTS_FULL;
        if (this.callbackSlots[index]) return SceKernelErrors.PSP_POWER_ERROR_TAKEN_SLOT;
        this.callbackSlots[index] = callbackId;
        const flags = PowerFlagsSet.BatteryExists | (this.scePowerIsPowerOnline() ? PowerFlagsSet.AcPower : 0);
        this.context.callbackManager.notify(callbackId, flags | (this.scePowerGetBatteryLifePercent() & PowerFlagsSet.BatteryPower));
        return slotIndex === -1 ? index : 0;
    }

    @nativeFunction(0xDB9D28DD, 150)
    @nativeFunction(0x315B8CB6, 660)
    @nativeFunction(0xDFA8BAF8, 150)
    @I32 scePowerUnregisterCallback(@I32 slotIndex: number) {
        if (slotIndex < 0 || slotIndex >= TOTAL_CALLBACK_SLOTS) return SceKernelErrors.PSP_POWER_ERROR_INVALID_SLOT;
        if (slotIndex >= USER_CALLBACK_SLOTS) return SceKernelErrors.PSP_POWER_ERROR_PRIVATE_SLOT;
        if (!this.callbackSlots[slotIndex]) return SceKernelErrors.PSP_POWER_ERROR_EMPTY_SLOT;
        this.callbackSlots[slotIndex] = 0;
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
    @I32 scePowerGetBatteryFullCapacity() { return Battery.capacityMAh; }

    @nativeFunction(0x94F5A53F, 150)
    @I32 scePowerGetBatteryRemainCapacity() {
        return Math.floor(this.context.battery.percent * Battery.capacityMAh / 100);
    }

    @nativeFunction(0xB999184C, 150)
    @I32 scePowerGetLowBatteryCapacity() { return Battery.lowPercent * Battery.capacityMAh / 100; }

    @nativeFunction(0xE8E4E204, 150)
    @I32 scePowerGetForceSuspendCapacity() { return Battery.suspendPercent * Battery.capacityMAh / 100; }

    @nativeFunction(0x78A1A796, 150)
    @I32 scePowerIsSuspendRequired() { return Number(this.context.battery.percent <= Battery.suspendPercent); }

    @nativeFunction(0x2085D15D, 150)
    @I32 scePowerGetBatteryLifePercent() { return this.context.battery.percent; }
	
	@nativeFunction(0x87440F5E, 150)
    @I32 scePowerIsPowerOnline() { return +this.context.battery.charging; }
	
	@nativeFunction(0x0AFD0D8B, 150)
    @I32 scePowerIsBatteryExist() { return 1; }
	
	@nativeFunction(0xD3075926, 150)
    @I32 scePowerIsLowBattery() { return +this.context.battery.isLowBattery; }
	
	@nativeFunction(0x1E490401, 150)
    @I32 scePowerIsBatteryCharging() { return +this.context.battery.charging; }
	
	// in minutes
	@nativeFunction(0x8EFB3FA2, 150)
    @I32 scePowerGetBatteryLifeTime() { return (this.context.battery.lifetime / 60) | 0; }
	
	@nativeFunction(0x483CE86B, 150)
    @I32 scePowerGetBatteryVolt() { return 4135; }
	@nativeFunction(0x28E12023, 150)
    @I32 scePowerGetBatteryTemp() { return 28; }
    @nativeFunction(0xD6D016EF, 150)
    @I32 scePowerLock(@I32 unknown: number) { return 0; }
    @nativeFunction(0xCA3D34C1, 150)
    @I32 scePowerUnlock(@I32 unknown: number) { return 0; }
    @nativeFunction(0xEFD3C963, 150)
    @I32 scePowerTick(type: number) { return 0; } // all = 0, suspend = 1, display = 6

	@nativeFunction(0xB4432BC8, 150)
    @I32 scePowerGetBatteryChargingStatus() {
		return PowerFlagsSet.BatteryExists | PowerFlagsSet.AcPower | PowerFlagsSet.BatteryPower;
	}
}


enum PowerFlagsSet {
	PowerSwitch = 0x80000000, // PSP_POWER_CB_POWER_SWITCH - Indicates the power switch it pushed, putting the unit into suspend mode
	HoldSwitch = 0x40000000, // PSP_POWER_CB_HOLD_SWITCH - Indicates the hold switch is on
	StandBy = 0x00080000, // PSP_POWER_CB_STANDBY - What is standby mode?
	ResumeComplete = 0x00040000, // PSP_POWER_CB_RESUME_COMPLETE - Indicates the resume process has been completed (only seems to be triggered when another event happens)
	Resuming = 0x00020000, // PSP_POWER_CB_RESUMING - Indicates the unit is resuming from suspend mode
	Suspending = 0x00010000, // PSP_POWER_CB_SUSPENDING - Indicates the unit is suspending, seems to occur due to inactivity
	AcPower = 0x00001000, // PSP_POWER_CB_AC_POWER - Indicates the unit is plugged into an AC outlet
	BatteryLow = 0x00000100, // PSP_POWER_CB_BATTERY_LOW - Indicates the battery charge level is low
	BatteryExists = 0x00000080, // PSP_POWER_CB_BATTERY_EXIST - Indicates there is a battery present in the unit
	BatteryPower = 0x0000007F, // PSP_POWER_CB_BATTPOWER - Unknown
}
