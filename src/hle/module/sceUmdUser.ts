import { SceKernelErrors } from '../SceKernelErrors';
import {AcceptCallbacks} from "../../global/utils";
import {registerStateCallback} from "../../global/state_callback";
import {EmulatorContext} from "../../emu/context";
import {UmdDiscType} from "../../format/iso";
import {Thread} from "../manager/thread";
import {KernelWaitQueue} from "../manager/waitqueue";
import {I32, nativeFunction, THREAD, U32} from "../utils";

export class sceUmdUser {
    private static readonly resumeStatWait = registerStateCallback('umd.resumeStatWait', (
        {umd, state}: {umd: sceUmdUser, state: number},
    ) => (state & umd.sceUmdGetDriveStat()) ? 0 : undefined);

	constructor(private context: EmulatorContext) { }

    private callbackId = 0;
    private readonly waiters = new KernelWaitQueue<number>(this, 'sceUmdWaitDriveStat');
    private activated = true;
    private allowReplace = false;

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
        if (state & this.sceUmdGetDriveStat()) {
            if (callbacks === AcceptCallbacks.YES) this.context.callbackManager.runPendingFromSyscall(thread, 0);
            return 0;
        }
        const delay = !timeout ? null : timeout === 1 && callbacks === AcceptCallbacks.NO ? 25 :
            timeout < 210 ? 240 : timeout;
        return this.waiters.wait(thread, state, delay, callbacks, {
            resume: sceUmdUser.resumeStatWait({umd: this, state}),
        });
    }

	@nativeFunction(0x8EF08FCE, 150)
    @U32 sceUmdWaitDriveStat(@THREAD thread: Thread, @U32 state: number) {
		return this.waitDriveStat(thread, state, 0, AcceptCallbacks.NO);
	}

	@nativeFunction(0x4A9E5E29, 150)
    @U32 sceUmdWaitDriveStatCB(@THREAD thread: Thread, @U32 state: number, @U32 timeout: number) {
		return this.waitDriveStat(thread, state, timeout, AcceptCallbacks.YES);
	}

	private _notify(data: number) {
        this.waiters.cleanup();
        for (const waiter of this.waiters.entries.slice()) {
            if (waiter.value & this.sceUmdGetDriveStat()) waiter.finish(0);
        }

		if (this.callbackId) this.context.callbackManager.notify(this.callbackId, data);
	}

    mediaChanged(inserted: boolean) {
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

	@nativeFunction(0xC6183D47, 150)
    @U32 sceUmdActivate(@U32 mode: number, @U32 drive: number) {
		const memory = this.context.memory;
        if ((mode !== UmdPowerMode.On && mode !== UmdPowerMode.Current) || !drive || (drive | 0) < 0 || !memory.isValidAddress(drive) ||
			memory.availableAfterAddress(drive) < 7 || memory.getPointerStream(drive, 7)?.readString(7) !== 'disc0:\0') {
			return SceKernelErrors.ERROR_ERRNO_INVALID_ARGUMENT;
		}
		this.activated = true;
		this._notify(this.activationStatus());
		return 0;
	}

	@nativeFunction(0xE83742BA, 150)
    @U32 sceUmdDeactivate(@U32 mode: number, @U32 drive: number) {
        if (mode > 18 || (mode === UmdPowerMode.Current && !drive) || (drive | 0) < 0) return SceKernelErrors.ERROR_ERRNO_INVALID_ARGUMENT;
        // The power-current mode leaves the mounted ISO's drive state as it is.
        if (mode === UmdPowerMode.Current) return 0;
		this.activated = false;
		this._notify(this.sceUmdGetDriveStat());
		return 0;
	}

	@nativeFunction(0x6B4A146C, 150)
    @U32 sceUmdGetDriveStat() {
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
        this.waiters.finishAll(SceKernelErrors.ERROR_KERNEL_WAIT_CANCELLED, -Infinity);
        return 0;
    }

	@nativeFunction(0x20628E6F, 150)
    @U32 sceUmdGetErrorStat() {
		//console.warn('called sceUmdGetErrorStat!');
        return 0;
	}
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
