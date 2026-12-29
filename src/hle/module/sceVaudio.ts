import {EmulatorContext} from "../../emu/context";
import {isValidSrcFrequency, PspAudioChannel} from "../../core/audio";
import {MathUtils} from "../../global/math";
import {Stream} from "../../global/stream";
import {registerStateCallback} from "../../global/state_callback";
import {AcceptCallbacks} from "../../global/utils";
import {outputSrc} from "../manager/audio";
import {Thread} from "../manager/thread";
import {SceKernelErrors} from "../SceKernelErrors";
import {I32, nativeFunction, PTR, THREAD} from "../utils";

// Approximate the tone characteristics named in the PSP manual.
const effectBoost = [
	{bass: 0, middle: 0, treble: 0}, // Off
	{bass: 0.8, middle: 0, treble: 0.8}, // Heavy
	{bass: 0, middle: 0.6, treble: 0}, // Pops
	{bass: 0.4, middle: 0, treble: 0.5}, // Jazz
	{bass: 0.5, middle: 0.28, treble: 0.48}, // Unique
];

interface VaudioToneState {
	channelId: number;
	rate: number;
	bass: [number, number];
	bassAndMiddle: [number, number];
}

export class sceVaudio {
	private static readonly stopReleased = registerStateCallback('vaudio.stopReleased', (
		data: PspAudioChannel | {module: sceVaudio, channel: PspAudioChannel},
	) => {
		if (data instanceof PspAudioChannel) data.stop();
		else if (data.module.drainingChannels?.delete(data.channel)) data.channel.stop();
	});
	private drainingChannels?: Map<PspAudioChannel, () => void>;
	private reserved = false;
	private alcEnabled = false;
	private alcState?: {channelId: number; gain: number};
	private effect = 0;
	private toneState?: VaudioToneState;

	constructor(private context: EmulatorContext) { }

	resetSrcReservation() {
		this.reserved = false;
		this.alcState = this.toneState = undefined;
		for (const [channel, cancel] of this.drainingChannels ?? []) {
			cancel();
			channel.stop();
		}
		this.drainingChannels?.clear();
	}

	@nativeFunction(0x03B6807D, 150)
	@I32 sceVaudioChReserve(@I32 sampleCount: number, @I32 frequency: number, @I32 format: number, @THREAD thread: Thread) {
		const audio = this.context.audio;
		if (audio.driverStopped) return SceKernelErrors.ERROR_AUDIO_CHANNEL_NOT_INIT;
		if (sampleCount !== 256 && sampleCount !== 576 && sampleCount !== 1024 && sampleCount !== 1152 && sampleCount !== 2048) {
			return SceKernelErrors.ERROR_INVALID_SIZE;
		}
		if (format !== 2) return SceKernelErrors.ERROR_INVALID_FORMAT;
		if (this.reserved) return SceKernelErrors.ERROR_BUSY;
		this.reserved = true;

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
		this.toneState = undefined;
		if (channel.playbackEnd > now) {
			const stop = clock.schedule(channel.playbackEnd - now, sceVaudio.stopReleased({module: this, channel: channel.channel}));
			(this.drainingChannels ??= new Map()).set(channel.channel, stop);
		} else channel.channel.stop();

		if (channel.queuedUntil.length && !channel.completion && !thread.state.insideInterrupt &&
			thread.manager.dispatchEnabled && thread.state.IC) {
			return thread.delay(channel.queuedUntil[0] - now, AcceptCallbacks.NO);
		}
		return 0;
	}

	@nativeFunction(0x8986295E, 150)
	@I32 sceVaudioOutputBlocking(@I32 volume: number, @PTR buffer: Stream | null, @THREAD thread: Thread) {
		const filter = this.effect || this.alcEnabled
			? (samples: Int16Array, rate: number, channelId: number) => this.processPcm(samples, rate, channelId)
			: undefined;
		return outputSrc(this.context.audio, volume, buffer, thread, filter);
	}

	@nativeFunction(0x346FBE94, 150, {disableInsideInterrupt: true})
	@I32 sceVaudioSetEffectType(@I32 effect: number, @I32 _volume: number) {
		if (effect < 0 || effect >= effectBoost.length) return SceKernelErrors.ERROR_INVALID_INDEX;
		// The firmware wrapper discards the public volume argument.
		this.effect = effect;
		if (!effect) this.toneState = undefined;
		return 0;
	}

	@nativeFunction(0xCBD4AC51, 150, {disableInsideInterrupt: true})
	@I32 sceVaudioSetAlcMode(@I32 mode: number) {
		if (mode !== 0 && mode !== 1) return SceKernelErrors.ERROR_INVALID_INDEX;
		const enabled = mode === 1;
		if (enabled !== this.alcEnabled) this.alcState = undefined;
		this.alcEnabled = enabled;
		return 0;
	}

	private processPcm(samples: Int16Array, rate: number, channelId: number) {
		if (samples.length % 16) return samples;
		const adjusted = this.effect ? this.equalize(samples, rate, channelId) : samples;
		if (this.alcEnabled) return this.normalizeLevel(adjusted, rate, channelId);
		return Int16Array.from(adjusted, value => MathUtils.clamp(Math.round(value), -32768, 32767));
	}

	private equalize(samples: Int16Array, rate: number, channelId: number) {
		let state = this.toneState;
		if (state?.channelId !== channelId || state.rate !== rate) {
			state = this.toneState = {channelId, rate, bass: [0, 0], bassAndMiddle: [0, 0]};
		}
		const {bass, middle, treble} = effectBoost[this.effect];
		const bassCoefficient = -Math.expm1(-2 * Math.PI * 240 / rate);
		const middleCoefficient = -Math.expm1(-2 * Math.PI * Math.min(3300, rate * 0.4) / rate);
		const adjusted = new Float64Array(samples.length);
		for (let index = 0; index < samples.length; index++) {
			const channel = index & 1;
			const sample = samples[index];
			const low = state.bass[channel] + bassCoefficient * (sample - state.bass[channel]);
			const lowAndMid = state.bassAndMiddle[channel] + middleCoefficient * (sample - state.bassAndMiddle[channel]);
			state.bass[channel] = low;
			state.bassAndMiddle[channel] = lowAndMid;
			adjusted[index] = sample + bass * low + middle * (lowAndMid - low) + treble * (sample - lowAndMid);
		}
		return adjusted;
	}

	private normalizeLevel(samples: Int16Array | Float64Array, rate: number, channelId: number) {
		const frames = samples.length / 2;
		let peak = 0, power = 0;
		for (const sample of samples) {
			peak = Math.max(peak, Math.abs(sample));
			power += sample * sample;
		}
		if (!peak) return samples instanceof Int16Array ? samples : new Int16Array(samples.length);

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
