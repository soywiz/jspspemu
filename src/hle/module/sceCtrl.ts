import {Stream} from "../../global/stream";
import {AcceptCallbacks, WaitingThreadInfo} from "../../global/utils";
import {EmulatorContext} from "../../emu/context";
import {I32, nativeFunction, PTR, THREAD, U32} from "../utils";
import {CTRL_SAMPLE_CAPACITY} from "../../core/controller";
import {Thread} from "../manager/thread";
import {SceKernelErrors} from "../SceKernelErrors";

export class sceCtrl {
    private idleReset = -1;
    private idleBack = -1;

	constructor(private context: EmulatorContext) { }

    private peekSamples(output: Stream | null, count: number, negative: boolean) {
        let copied = 0;
        if (count < 0 || count > CTRL_SAMPLE_CAPACITY) copied = SceKernelErrors.ERROR_INVALID_SIZE | 0;
        else if (output && output !== Stream.INVALID) copied = this.context.controller.peekSamples(output, count, negative);
        this.context.threadManager.clock.advance(330 + 45 * Math.max(copied, 0));
        return copied;
    }

    private readSamples(thread: Thread, output: Stream | null, count: number, negative: boolean) {
        if (count < 0 || count > CTRL_SAMPLE_CAPACITY) return SceKernelErrors.ERROR_INVALID_SIZE;
        if (!thread.manager.dispatchEnabled || !thread.state.IC) return SceKernelErrors.ERROR_KERNEL_WAIT_CAN_NOT_WAIT;
        if (thread.state.insideInterrupt) return SceKernelErrors.ERROR_KERNEL_CANNOT_BE_CALLED_FROM_INTERRUPT;
        if (!output || output === Stream.INVALID) return 0;
        const controller = this.context.controller;
        const result = controller.readSamples(output, count, negative);
        if (typeof result === 'number') return result;
        return new WaitingThreadInfo('sceCtrlReadBuffer', controller, result, AcceptCallbacks.NO);
    }

    @nativeFunction(0x3A622550, 150)
    @nativeFunction(0xC4AAD55F, 371)
    @nativeFunction(0x2BA616AF, 660)
    @U32 sceCtrlPeekBufferPositive(@PTR output: Stream | null, @I32 count: number) {
        return this.peekSamples(output, count, false);
    }

    @nativeFunction(0xC152080A, 150)
    @U32 sceCtrlPeekBufferNegative(@PTR output: Stream | null, @I32 count: number) {
        return this.peekSamples(output, count, true);
    }

    @nativeFunction(0x1F803938, 150)
    @nativeFunction(0x454455AC, 371)
    @nativeFunction(0xD073ECA4, 620)
    @nativeFunction(0x9F3038AC, 639)
    @nativeFunction(0xBE30CED0, 660)
    @U32 sceCtrlReadBufferPositive(@THREAD thread: Thread, @PTR output: Stream | null, @I32 count: number) {
        return this.readSamples(thread, output, count, false);
    }

    @nativeFunction(0x60B81F86, 150)
    @U32 sceCtrlReadBufferNegative(@THREAD thread: Thread, @PTR output: Stream | null, @I32 count: number) {
        return this.readSamples(thread, output, count, true);
    }

	@nativeFunction(0x6A2774F3, 150)
    @nativeFunction(0x6D74BF08, 371)
    @U32 sceCtrlSetSamplingCycle(@I32 samplingCycle: number) {
        if (samplingCycle !== 0 && (samplingCycle < 5555 || samplingCycle > 20000)) return SceKernelErrors.ERROR_INVALID_VALUE;
        return this.context.controller.setSamplingCycle(samplingCycle);
    }

    @nativeFunction(0x02BAAD91, 150)
    @U32 sceCtrlGetSamplingCycle(@PTR output: Stream | null) {
        if (output && output !== Stream.INVALID && output.available >= 4) output.writeInt32(this.context.controller.samplingCycle);
        return 0;
    }

	@nativeFunction(0x1F4011E6, 150)
    @nativeFunction(0xF6E94EA3, 150)
    @nativeFunction(0x28E71A16, 371)
    @U32 sceCtrlSetSamplingMode(@I32 samplingMode: number) {
        if (samplingMode !== 0 && samplingMode !== 1) return SceKernelErrors.ERROR_INVALID_MODE;
        const controller = this.context.controller;
        const previous = controller.samplingMode;
        controller.samplingMode = samplingMode;
        return previous;
    }

    @nativeFunction(0xDA6B76A1, 150)
    @nativeFunction(0xF8EC18BD, 150)
    @U32 sceCtrlGetSamplingMode(@PTR output: Stream | null) {
        if (output && output !== Stream.INVALID && output.available >= 4) output.writeInt32(this.context.controller.samplingMode);
        return 0;
    }

    @nativeFunction(0xB1D0E5CD, 150)
    @U32 sceCtrlPeekLatch(@PTR output: Stream | null) {
        return this.context.controller.readLatch(output, false);
    }

    @nativeFunction(0x0B588501, 150)
    @U32 sceCtrlReadLatch(@PTR output: Stream | null) {
        return this.context.controller.readLatch(output, true);
    }

    @nativeFunction(0x7CA723DC, 150)
    @I32 sceCtrlSetButtonIntercept(@U32 buttons: number, @I32 intercept: number) {
        this.context.controller.setButtonIntercept(buttons, intercept !== 0);
        return 0;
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
