import {EmulatorContext} from "../../emu/context";
import {isValidSrcFrequency} from "../../core/audio";
import {AcceptCallbacks} from "../../global/utils";
import {Thread} from "../manager/thread";
import {SceKernelErrors} from "../SceKernelErrors";
import {I32, nativeFunction, THREAD} from "../utils";

export class sceVaudio {
	private reserved = false;

	constructor(private context: EmulatorContext) { }

	@nativeFunction(0x03B6807D, 150)
	@I32 sceVaudioChReserve(@I32 sampleCount: number, @I32 frequency: number, @I32 format: number, @THREAD thread: Thread) {
		if (sampleCount !== 256 && sampleCount !== 576 && sampleCount !== 1024 && sampleCount !== 1152 && sampleCount !== 2048) {
			return SceKernelErrors.ERROR_INVALID_SIZE;
		}
		if (format !== 2) return SceKernelErrors.ERROR_INVALID_FORMAT;
		if (this.reserved) return SceKernelErrors.ERROR_BUSY;
		this.reserved = true;

		const audio = this.context.audio;
		let result = 0;
		if (!isValidSrcFrequency(frequency)) result = SceKernelErrors.ERROR_AUDIO_INVALID_FREQUENCY;
		else if (audio.srcChannel) result = SceKernelErrors.ERROR_AUDIO_CHANNEL_ALREADY_RESERVED;
		else audio.reserveSrcChannel(sampleCount, frequency);
		return thread.delay(250, AcceptCallbacks.NO, result);
	}

	@nativeFunction(0x67585DFD, 150)
	@I32 sceVaudioChRelease() {
		this.reserved = false;
		const audio = this.context.audio;
		if (!audio.srcChannel) return SceKernelErrors.ERROR_AUDIO_CHANNEL_NOT_RESERVED;
		audio.releaseSrcChannel();
		return 0;
	}
}
