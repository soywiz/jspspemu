import {EmulatorContext} from "../../emu/context";
import {isValidSrcFrequency, PspAudioChannel} from "../../core/audio";
import {Stream} from "../../global/stream";
import {registerStateCallback} from "../../global/state_callback";
import {AcceptCallbacks} from "../../global/utils";
import {outputSrc} from "../manager/audio";
import {Thread} from "../manager/thread";
import {SceKernelErrors} from "../SceKernelErrors";
import {I32, nativeFunction, PTR, THREAD} from "../utils";

export class sceVaudio {
	private static readonly stopReleased = registerStateCallback('vaudio.stopReleased', (channel: PspAudioChannel) => channel.stop());
	private reserved = false;
	private alcEnabled = false;
	private alcState?: {channelId: number; gain: number};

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

	@nativeFunction(0x27ACC20B, 150)
	@I32 sceVaudioChReserveBuffering(@I32 sampleCount: number, @I32 frequency: number, @I32 format: number, @THREAD thread: Thread) {
		// Firmware selects a buffering mode in the same SRC reserve path. Its separate timing is unverified.
		return this.sceVaudioChReserve(sampleCount, frequency, format, thread);
	}

	@nativeFunction(0x67585DFD, 150)
	@I32 sceVaudioChRelease(@THREAD thread: Thread) {
		this.reserved = false;
		const audio = this.context.audio;
		const clock = thread.manager.clock;
		const now = clock.microseconds;
		const channel = audio.getSrcChannel(now);
		if (!channel) return SceKernelErrors.ERROR_AUDIO_CHANNEL_NOT_RESERVED;
		if (channel.queuedUntil.length >= 2) return SceKernelErrors.ERROR_AUDIO_CHANNEL_ALREADY_RESERVED;

		// Release the reservation while the hardware finishes the queued audio.
		audio.srcChannel = null;
		if (channel.playbackEnd > now) clock.schedule(channel.playbackEnd - now, sceVaudio.stopReleased(channel.channel));
		else channel.channel.stop();

		if (channel.queuedUntil.length && !channel.completion && !thread.state.insideInterrupt &&
			thread.manager.dispatchEnabled && thread.state.IC) {
			return thread.delay(channel.queuedUntil[0] - now, AcceptCallbacks.NO);
		}
		return 0;
	}

	@nativeFunction(0x8986295E, 150)
	@I32 sceVaudioOutputBlocking(@I32 volume: number, @PTR buffer: Stream | null, @THREAD thread: Thread) {
		const filter = this.alcEnabled
			? (samples: Int16Array, rate: number, channelId: number) => this.normalizeLevel(samples, rate, channelId)
			: undefined;
		return outputSrc(this.context.audio, volume, buffer, thread, filter);
	}

	@nativeFunction(0xCBD4AC51, 150, {disableInsideInterrupt: true})
	@I32 sceVaudioSetAlcMode(@I32 mode: number) {
		if (mode !== 0 && mode !== 1) return SceKernelErrors.ERROR_INVALID_INDEX;
		const enabled = mode === 1;
		if (enabled !== this.alcEnabled) this.alcState = undefined;
		this.alcEnabled = enabled;
		return 0;
	}

	private normalizeLevel(samples: Int16Array, rate: number, channelId: number) {
		const frames = samples.length / 2;
		if (frames % 8) return samples;
		let peak = 0, power = 0;
		for (const sample of samples) {
			peak = Math.max(peak, Math.abs(sample));
			power += sample * sample;
		}
		if (!peak) return samples;

		// Approximate the ME normalizer with linked stereo RMS gain and a peak limit.
		const ceiling = 32767 / peak;
		const targetRms = 4096;
		const desired = Math.min(4, ceiling, targetRms / Math.sqrt(power / samples.length));
		const previous = this.alcState?.channelId === channelId ? this.alcState.gain : 1;
		const start = Math.min(previous, ceiling);
		const timeConstant = desired < start ? 0.008 : 0.120;
		const blend = -Math.expm1(-frames / (rate * timeConstant));
		const end = start + (desired - start) * blend;
		this.alcState = {channelId, gain: end};

		const output = new Int16Array(samples.length);
		const gainPerFrame = (end - start) / (frames - 1);
		for (let frame = 0; frame < frames; frame++) {
			const gain = start + frame * gainPerFrame;
			const index = frame * 2;
			output[index] = Math.round(samples[index] * gain);
			output[index + 1] = Math.round(samples[index + 1] * gain);
		}
		return output;
	}
}
