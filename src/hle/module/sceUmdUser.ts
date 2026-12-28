import { SceKernelErrors } from '../SceKernelErrors';
import type {CpuState} from "../../core/cpu/cpu_core";
import {AcceptCallbacks} from "../../global/utils";
import {registerStateCallback} from "../../global/state_callback";
import {EmulatorContext} from "../../emu/context";
import {UmdDiscType} from "../../format/iso";
import {Thread} from "../manager/thread";
import {KernelWaitQueue} from "../manager/waitqueue";
import {CPUSTATE, I32, nativeFunction, THREAD, U32, VOID} from "../utils";

interface UmdDriveCallback { address: number; argument: number; gp: number; }
type UmdDriveOperation = 'activate' | 'deactivate';

// Current MediaMan errno values and their equivalents for titles without a compiled SDK version.
const legacyErrors = new Map([
    [0x8001005B, 0x80010024], // ENAMETOOLONG
    [0x80010070, 0x80010062], // EADDRINUSE
    [0x80010071, 0x80010067], // ECONNABORTED
    [0x80010074, 0x8001006E], // ETIMEDOUT
    [0x80010086, 0x8001B000], // ENOTSUP
    [0x80010087, 0x8001007B], // ENOMEDIUM
    [0x8001B006, 0x8001007C], // EMEDIUMTYPE
]);
const UMD_EVENT_FLAG_ATTRIBUTES = 0x201;
const EVENT_WAIT_OR = 1;

export class sceUmdUser {
    private static readonly resumeStatWait = registerStateCallback('umd.resumeStatWait', (
        {umd, state}: {umd: sceUmdUser, state: number},
    ) => (state & umd.sceUmdGetDriveStat()) ? 0 : undefined);

	constructor(private context: EmulatorContext) { }

    private callbackId = 0;
    // Older states bind this queue. States saved after the MediaMan change can omit it.
    private readonly waiters: KernelWaitQueue<number> | undefined =
        new KernelWaitQueue<number>(this, 'sceUmdWaitDriveStat');
    private driveEventFlag?: number;
    private driveStatus?: number;
    private activated = true;
    private allowReplace = false;
    private errorStatus?: number;
    private activateCallback?: UmdDriveCallback | null;
    private deactivateCallback?: UmdDriveCallback | null;

    get replacementAllowed() { return this.allowReplace; }

    @nativeFunction(0x87533940, 200)
    @U32 sceUmdReplaceProhibit() {
        if (!(this.sceUmdGetDriveStat() & PspUmdState.PSP_UMD_READABLE)) return SceKernelErrors.ERROR_UMD_NOT_READY;
        this.allowReplace = false;
        return 0;
    }

    @nativeFunction(0xCBE9F02A, 200)
    @U32 sceUmdReplacePermit() {
        this.allowReplace = true;
        return 0;
    }

	@nativeFunction(0xAEE7404D, 150)
	@U32 sceUmdRegisterUMDCallBack(@I32 callbackId: number) {
		if (!this.context.callbackManager.get(callbackId)) return SceKernelErrors.ERROR_ERRNO_INVALID_ARGUMENT;
		this.callbackId = callbackId;
		return 0;
	}

	@nativeFunction(0xBD2BDE07, 150)
    @U32 sceUmdUnRegisterUMDCallBack(@I32 callbackId: number) {
		if (this.callbackId !== callbackId) return SceKernelErrors.ERROR_ERRNO_INVALID_ARGUMENT;
		this.callbackId = 0;
		return this.context.compiledSdkVersion > 0x03000000 ? 0 : callbackId;
	}

	@nativeFunction(0x46EBB729, 150)
    @U32 sceUmdCheckMedium() {
		return this.context.umdMedia?.inserted === false ? UmdCheckMedium.NoDisc : UmdCheckMedium.Inserted;
	}

    private waitDriveStat(thread: Thread, state: number, timeout: number, callbacks: AcceptCallbacks) {
        const allowed = PspUmdState.PSP_UMD_NOT_PRESENT | PspUmdState.PSP_UMD_PRESENT | PspUmdState.PSP_UMD_NOT_READY |
            PspUmdState.PSP_UMD_READY | PspUmdState.PSP_UMD_READABLE;
        if (!(state & allowed)) return SceKernelErrors.ERROR_ERRNO_INVALID_ARGUMENT;
        if (thread.state.insideInterrupt) return SceKernelErrors.ERROR_KERNEL_CANNOT_BE_CALLED_FROM_INTERRUPT;
        if (!thread.manager.dispatchEnabled || !thread.state.IC) return SceKernelErrors.ERROR_KERNEL_WAIT_CAN_NOT_WAIT;
        thread.manager.clock.advance(520);
        const flag = this.getDriveEventFlag();
        const flags = thread.manager.eventFlags;
        if (flags.poll(flag, state, EVENT_WAIT_OR, null) === 0) {
            if (callbacks === AcceptCallbacks.YES) this.context.callbackManager.runPendingFromSyscall(thread, 0);
            return 0;
        }
        const delay = !timeout ? null : timeout === 1 && callbacks === AcceptCallbacks.NO ? 25 :
            timeout < 210 ? 240 : timeout;
        return flags.wait(thread, flag, state, EVENT_WAIT_OR, null, delay, callbacks);
    }

	@nativeFunction(0x8EF08FCE, 150)
    @U32 sceUmdWaitDriveStat(@THREAD thread: Thread, @U32 state: number) {
		return this.waitDriveStat(thread, state, 0, AcceptCallbacks.NO);
	}

	@nativeFunction(0x4A9E5E29, 150)
    @U32 sceUmdWaitDriveStatCB(@THREAD thread: Thread, @U32 state: number, @U32 timeout: number) {
		return this.waitDriveStat(thread, state, timeout, AcceptCallbacks.YES);
	}

    getDriveEventFlag() {
        if (this.driveEventFlag === undefined) {
            const flags = this.context.threadManager.eventFlags;
            this.driveEventFlag = flags.create('SceMediaManUser', UMD_EVENT_FLAG_ATTRIBUTES, 0);
            flags.set(this.driveEventFlag, this.sceUmdGetDriveStat(), -Infinity);
        }
        return this.driveEventFlag;
    }

    updateDriveStatus(bits: number, set: boolean) {
        const flag = this.getDriveEventFlag();
        const flags = this.context.threadManager.eventFlags;
        const old = this.sceUmdGetDriveStat();
        this.driveStatus = (set ? old | bits : old & ~bits) >>> 0;
        if (set) {
            flags.set(flag, bits, -Infinity);
            this.wakeLegacyWaiters();
        } else flags.clear(flag, ~bits);
    }

    private wakeLegacyWaiters() {
        if (!this.waiters) return;
        this.waiters.cleanup();
        for (const waiter of this.waiters.entries.slice()) {
            if (waiter.value & this.sceUmdGetDriveStat()) waiter.finish(0);
        }
    }

	private _notify(data: number) {
        if (this.driveEventFlag !== undefined) {
            const flags = this.context.threadManager.eventFlags;
            flags.clear(this.driveEventFlag, 0);
            flags.set(this.driveEventFlag, this.sceUmdGetDriveStat(), -Infinity);
        }
        this.wakeLegacyWaiters();
		if (this.callbackId) this.context.callbackManager.notify(this.callbackId, data);
	}

    mediaChanged(inserted: boolean) {
        this.driveStatus = undefined;
        let state = PspUmdState.PSP_UMD_NOT_PRESENT;
        if (inserted) state = this.activated ? this.activationStatus() : this.sceUmdGetDriveStat();
        this._notify(state | PspUmdState.PSP_UMD_CHANGED);
    }

    private activationStatus() {
        if (this.sceUmdCheckMedium() === UmdCheckMedium.NoDisc) {
            return PspUmdState.PSP_UMD_NOT_PRESENT | PspUmdState.PSP_UMD_NOT_READY;
        }
        const ready = this.context.compiledSdkVersion !== 0 ? PspUmdState.PSP_UMD_READY : 0;
        return PspUmdState.PSP_UMD_READABLE | ready | PspUmdState.PSP_UMD_PRESENT;
    }

	setDriveCallback(operation: UmdDriveOperation, address: number, argument = 0, gp = 0) {
        // An unset slot uses the emulator's ISO backend. Explicit unregistration clears that slot.
        const callback = address ? {address, argument, gp} : null;
        if (operation === 'activate') this.activateCallback = callback;
        else this.deactivateCallback = callback;
    }

    private runDriveCallback(callback: UmdDriveCallback | null | undefined, state: CpuState, mode: number) {
        if (callback === undefined) return 0;
        if (callback === null) return SceKernelErrors.ERROR_UMD_NO_DISC;
        return this.context.interop.execute(state, callback.address, [mode, callback.argument], callback.gp) >>> 0;
    }

	@nativeFunction(0xC6183D47, 150)
    @U32 sceUmdActivate(@CPUSTATE state: CpuState, @U32 mode: number, @U32 drive: number) {
		const memory = this.context.memory;
        if ((mode !== UmdPowerMode.On && mode !== UmdPowerMode.Current) || !drive || (drive | 0) < 0 || !memory.isValidAddress(drive) ||
			memory.availableAfterAddress(drive) < 7 || memory.getPointerStream(drive, 7)?.readString(7) !== 'disc0:\0') {
			return SceKernelErrors.ERROR_ERRNO_INVALID_ARGUMENT;
		}
		const callback = this.activateCallback;
        this.errorStatus = callback === undefined && this.sceUmdCheckMedium() === UmdCheckMedium.NoDisc
            ? SceKernelErrors.ERROR_UMD_NO_DISC : this.runDriveCallback(callback, state, mode);
        if (this.errorStatus === 0 || callback === undefined) {
			this.activated = true;
            if (callback === undefined) this.driveStatus = undefined;
			this._notify(this.activationStatus());
        }
		return 0;
	}

	@nativeFunction(0xE83742BA, 150)
    @U32 sceUmdDeactivate(@CPUSTATE state: CpuState, @U32 mode: number, @U32 drive: number) {
        if (mode > 18 || (mode === UmdPowerMode.Current && !drive) || (drive | 0) < 0) return SceKernelErrors.ERROR_ERRNO_INVALID_ARGUMENT;
        this.errorStatus = this.runDriveCallback(this.deactivateCallback, state, mode);
        // The power-current mode leaves the mounted ISO's drive state as it is.
        if (mode === UmdPowerMode.Current || this.errorStatus !== 0) return 0;
		this.activated = false;
        if (this.deactivateCallback === undefined) this.driveStatus = undefined;
		this._notify(this.sceUmdGetDriveStat());
		return 0;
	}

	@nativeFunction(0x6B4A146C, 150)
    @U32 sceUmdGetDriveStat() {
        if (this.driveStatus !== undefined) return this.driveStatus;
        if (this.sceUmdCheckMedium() === UmdCheckMedium.NoDisc) {
            return PspUmdState.PSP_UMD_NOT_PRESENT | (this.activated ? 0 : PspUmdState.PSP_UMD_NOT_READY);
        }
        return PspUmdState.PSP_UMD_PRESENT | PspUmdState.PSP_UMD_READY | (this.activated ? PspUmdState.PSP_UMD_READABLE : 0);
	}

	@nativeFunction(0x340B7686, 150)
    @U32 sceUmdGetDiscInfo(@U32 address: number) {
		const memory = this.context.memory;
		if (!address || (address | 0) < 0 || !memory.isValidAddress(address) ||
			memory.availableAfterAddress(address) < 8 || memory.readUInt32(address) !== 8) {
			return SceKernelErrors.ERROR_ERRNO_INVALID_ARGUMENT;
		}
		memory.writeInt32(address + 4, UmdDiscType.Game);
		return 0;
	}

	@nativeFunction(0x56202973, 150)
    @U32 sceUmdWaitDriveStatWithTimer(@THREAD thread: Thread, @U32 state: number, @U32 timeout: number) {
        return this.waitDriveStat(thread, state, timeout, AcceptCallbacks.NO);
    }

    @nativeFunction(0x6AF9B50A, 150)
    @U32 sceUmdCancelWaitDriveStat() {
        this.waiters?.finishAll(SceKernelErrors.ERROR_KERNEL_WAIT_CANCELLED, -Infinity);
        const result = this.context.threadManager.eventFlags.cancel(this.getDriveEventFlag(), this.sceUmdGetDriveStat(), null, -Infinity);
        return typeof result === 'number' ? result : 0;
    }

	@nativeFunction(0x20628E6F, 150)
    @U32 sceUmdGetErrorStat() {
		return this.mapErrorStatus(this.getErrorStatus());
	}

    mapErrorStatus(status: number) {
        return this.context.compiledSdkVersion ? status : legacyErrors.get(status) ?? status;
    }

    getErrorStatus() { return this.errorStatus ?? 0; }

    setErrorStatus(status: number) { this.errorStatus = status; }
}

export class sceUmd {
    constructor(private context: EmulatorContext) { }

    private get drive() { return this.context.moduleManager.getByName('sceUmdUser').getInstance(sceUmdUser)!; }

    @nativeFunction(0x3D0DECD5, 150)
    @nativeFunction(0xD2214D75, 660)
    @I32 sceUmdGetUserEventFlagId() { return this.drive.getDriveEventFlag(); }

    @nativeFunction(0xD45D1FE6, 150)
    @nativeFunction(0xB7BF4C31, 660)
    @U32 sceUmdGetDriveStatus() { return this.drive.sceUmdGetDriveStat(); }

    @nativeFunction(0x230666E3, 150)
    @nativeFunction(0x982272FE, 660)
    @VOID sceUmdSetDriveStatus(@U32 bits: number) { this.drive.updateDriveStatus(bits, true); }

    @nativeFunction(0xAE53DC2D, 150)
    @nativeFunction(0x6EDF57F1, 660)
    @VOID sceUmdClearDriveStatus(@U32 bits: number) { this.drive.updateDriveStatus(bits, false); }

    @nativeFunction(0x8DCFBA06, 660)
    @U32 sceUmdWaitDriveStatWithTimer(@THREAD thread: Thread, @U32 state: number, @U32 timeout: number) {
        return this.drive.sceUmdWaitDriveStatWithTimer(thread, state, timeout);
    }

    @nativeFunction(0x98AFBD10, 660)
    @U32 sceUmdWaitDriveStatCB(@THREAD thread: Thread, @U32 state: number, @U32 timeout: number) {
        return this.drive.sceUmdWaitDriveStatCB(thread, state, timeout);
    }

    @nativeFunction(0x18E225C8, 660)
    @U32 sceUmdCancelWaitDriveStat() { return this.drive.sceUmdCancelWaitDriveStat(); }

    @nativeFunction(0x9B22AED7, 150)
    @nativeFunction(0x07E98AF8, 660)
    @U32 sceUmdSetErrorStatus(@U32 status: number) {
        this.drive.setErrorStatus(status);
        return 0;
    }

    @nativeFunction(0x71F81482, 150)
    @nativeFunction(0x666580EA, 660)
    @U32 sceUmdGetErrorStatus() { return this.drive.getErrorStatus(); }

    @nativeFunction(0x040A7090, 660)
    @U32 sceUmd_040A7090(@U32 status: number) { return this.drive.mapErrorStatus(status); }

    @nativeFunction(0x086DDC0D, 150)
    @nativeFunction(0x9B0F59CE, 660)
    @U32 sceUmdRegisterActivateCallBack(@CPUSTATE state: CpuState, @U32 address: number, @U32 argument: number) {
        this.drive.setDriveCallback('activate', address, argument, state.GP);
        return 0;
    }

    @nativeFunction(0x319ED97C, 150)
    @nativeFunction(0x72B1C5B5, 660)
    @VOID sceUmdUnRegisterActivateCallBack() { this.drive.setDriveCallback('activate', 0); }

    @nativeFunction(0x2D81508D, 150)
    @nativeFunction(0xD1C80E51, 660)
    @U32 sceUmdRegisterDeactivateCallBack(@CPUSTATE state: CpuState, @U32 address: number, @U32 argument: number) {
        this.drive.setDriveCallback('deactivate', address, argument, state.GP);
        return 0;
    }

    @nativeFunction(0xBBB5F05C, 150)
    @nativeFunction(0x99CA645A, 660)
    @VOID sceUmdUnRegisterDeactivateCallBack() { this.drive.setDriveCallback('deactivate', 0); }
}

const enum UmdPowerMode {
    On = 1,
    Current = 2,
}

enum UmdCheckMedium {
	NoDisc = 0,
	Inserted = 1,
}

enum PspUmdState {
	PSP_UMD_INIT = 0x00,
	PSP_UMD_NOT_PRESENT = 0x01,
	PSP_UMD_PRESENT = 0x02,
	PSP_UMD_CHANGED = 0x04,
	PSP_UMD_NOT_READY = 0x08,
	PSP_UMD_READY = 0x10,
	PSP_UMD_READABLE = 0x20,
}
