import {Stream} from "../../global/stream";
import {AcceptCallbacks, WaitingThreadInfo} from "../../global/utils";
import {EmulatorContext} from "../../emu/context";
import {I32, nativeFunction, PTR, THREAD, U32} from "../utils";
import {CTRL_SAMPLE_CAPACITY, SceCtrlData} from "../../core/controller";
import {Thread} from "../manager/thread";
import {SceKernelErrors} from "../SceKernelErrors";

export class sceCtrl {
    private idleReset = -1;
    private idleBack = -1;

	constructor(private context: EmulatorContext) { }

	@nativeFunction(0x3A622550, 150)
    @U32 sceCtrlPeekBufferPositive(@PTR sceCtrlDataPtr: Stream, @I32 count: number) {
        if (count < 0 || count > CTRL_SAMPLE_CAPACITY) return SceKernelErrors.ERROR_INVALID_SIZE;
        return this.context.controller.peekSamples(sceCtrlDataPtr, count);
    }

	@nativeFunction(0x1F803938, 150, {disableInsideInterrupt: true})
    @U32 sceCtrlReadBufferPositive(@THREAD thread: Thread, @PTR sceCtrlDataPtr: Stream, @I32 count: number) {
        if (count < 0 || count > CTRL_SAMPLE_CAPACITY) return SceKernelErrors.ERROR_INVALID_SIZE;
        if (!thread.manager.dispatchEnabled) return SceKernelErrors.ERROR_KERNEL_WAIT_CAN_NOT_WAIT;
        const controller = this.context.controller;
        const result = controller.readSamples(sceCtrlDataPtr, count);
        if (typeof result === 'number') return result;
        return new WaitingThreadInfo('sceCtrlReadBufferPositive', controller, result, AcceptCallbacks.NO);
    }

	@nativeFunction(0x6A2774F3, 150)
    @U32 sceCtrlSetSamplingCycle(@I32 samplingCycle: number) {
        //console.warn('Not implemented sceCtrl.sceCtrlSetSamplingCycle');
        return 0;
    }

	@nativeFunction(0x1F4011E6, 150)
    @U32 sceCtrlSetSamplingMode(@I32 samplingMode: number) {
        //console.warn('Not implemented sceCtrl.sceCtrlSetSamplingMode');
        return 0;
	}

	private lastLatchData = new SceCtrlData();

	_peekLatch(currentLatchPtr: Stream) {
        const ButtonsNew = this.context.controller.data.buttons;
        const ButtonsOld = this.lastLatchData.buttons;
        const ButtonsChanged = ButtonsOld ^ ButtonsNew;

        currentLatchPtr.writeInt32(ButtonsNew & ButtonsChanged); // uiMake
		currentLatchPtr.writeInt32(ButtonsOld & ButtonsChanged); // uiBreak
		currentLatchPtr.writeInt32(ButtonsNew); // uiPress
		currentLatchPtr.writeInt32((ButtonsOld & ~ButtonsNew) & ButtonsChanged); // uiRelease

		return this.context.controller.latchSamplingCount;
	}

	@nativeFunction(0x0B588501, 150)
	@U32 sceCtrlReadLatch(@PTR currentLatchPtr: Stream) {
		try {
			return this._peekLatch(currentLatchPtr);
		} finally {
			this.lastLatchData.copyFrom(this.context.controller.data);
			this.context.controller.latchSamplingCount = 0;
		}
	}

	@nativeFunction(0xA7144800, 150)
    @U32 sceCtrlSetIdleCancelThreshold(@I32 idleReset: number, @I32 idleBack: number) {
        if (idleReset < -1 || idleReset > 128 || idleBack < -1 || idleBack > 128) {
            return SceKernelErrors.ERROR_INVALID_VALUE;
        }
        this.idleReset = idleReset;
        this.idleBack = idleBack;
        return 0;
    }

    @nativeFunction(0x687660FA, 150)
    @U32 sceCtrlGetIdleCancelThreshold(@U32 idleResetAddress: number, @U32 idleBackAddress: number) {
        const memory = this.context.memory;
        if ((idleResetAddress && (idleResetAddress % 4 !== 0 || !memory.isValidAddress(idleResetAddress))) ||
            (idleBackAddress && (idleBackAddress % 4 !== 0 || !memory.isValidAddress(idleBackAddress)))) {
            return SceKernelErrors.ERROR_PRIV_REQUIRED;
        }
        if (idleResetAddress) memory.writeInt32(idleResetAddress, this.idleReset);
        if (idleBackAddress) memory.writeInt32(idleBackAddress, this.idleBack);
        return 0;
    }
}
