import {SceKernelErrors} from '../SceKernelErrors';
import {Stream} from "../../global/stream";
import {AcceptCallbacks, Compensate, PromiseFast, WaitingThreadInfo} from "../../global/utils";
import {MathUtils} from "../../global/math";
import {registerStateCallback} from "../../global/state_callback";
import {EmulatorContext} from "../../emu/context";
import {I32, nativeFunction, PTR, THREAD, U32} from "../utils";
import {isValidSrcFrequency, PspAudioChannel} from "../../core/audio";
import {adjustAnalogInputLevel, configureAnalogInputLevel, type AnalogInputLevel} from "../../core/analog_audio_input";
import {Thread} from "../manager/thread";
import {cancelAudioWait, outputSrc} from "../manager/audio";
import {sceVaudio} from "./sceVaudio";

const mixerBlockSize = 64;
const nativeAudioRate = 44100;
const defaultMixerBlockTime = mixerBlockSize * 1000000 / nativeAudioRate;

interface AnalogInputCapture {
	address: number;
	count: number;
	frequency: number;
	startedAt: number;
	level?: AnalogInputLevel;
}

type AnalogInputRequest = Pick<AnalogInputCapture, 'address' | 'count' | 'frequency'>;

type WaitingAnalogCapture = (AnalogInputRequest | {address?: undefined}) & {
	thread: Thread;
	promise: PromiseFast<number>;
	resolve: (value: number) => void;
};

export class sceAudio {
	private static readonly stopDriver = registerStateCallback('audio.stopDriver', (
		{channel, driver, deadline}: {channel: Channel, driver: PspAudioChannel, deadline: number},
	) => {
		if (channel.allocated || channel.channel !== driver || channel.bufferEnd + (channel.blockTime ?? defaultMixerBlockTime) > deadline) return;
		driver.stop();
		channel.channel = null;
	});
	private static readonly finishOutput = registerStateCallback('audio.finishOutput', (
		{module, channel, leftVolume, rightVolume, buffer, thread, promise, resolve, paced}: {module: sceAudio, channel: Channel,
			leftVolume: number, rightVolume: number, buffer: Stream | null, thread: Thread, promise: PromiseFast<number>,
			resolve: (value: number) => void, paced?: boolean},
	) => {
		channel.waiting = false;
		const result = module.queuePcm(channel, leftVolume, rightVolume, buffer, thread);
		const completion = module.finishPcmOutput(thread, result, paced);
		if (typeof completion === 'number') thread.completeWait(promise, completion);
		else thread.suspendUntilDone(completion);
		resolve(result);
	});
	private static readonly finishInput = registerStateCallback('audio.finishInput', (
		{module, count, address, frequency, thread, blocking, capture, finish, inputLevel}: {module: sceAudio, count: number, address: number, frequency?: number,
			thread: Thread, blocking: boolean, capture: PromiseFast<number>, finish: (value: number) => void, inputLevel?: AnalogInputLevel},
	) => {
		if (module.inputCapture !== capture) return;
		if (module.analogInput) {
			module.publishAnalogInput(count);
			module.analogInput = undefined;
		} else {
			const analog = !module.inputUsb;
			module.writeInputSamples(analog && !module.hasAnalogInputBuffer ? 0 : address, count, frequency, inputLevel, analog);
			if (analog) module.inputSamples = count;
			else module.usbInputSamples = count;
		}
		module.inputCapture = null;
		module.inputCancel = undefined;
		if (!module.inputUsb) module.lastAnalogCaptureEnd = thread.manager.clock.microseconds;
		if (blocking) thread.completeWait(capture, count);
		finish(count);
		const next = module.waitingAnalogCapture;
		module.waitingAnalogCapture = undefined;
		if (next && next.thread.waitingPromise === next.promise) {
			const result = next.address === undefined ? 0 : module.captureInput(next.count, next.frequency, next.address, next.thread);
			next.thread.completeWait(next.promise, result);
			next.resolve(result);
		}
	});
	private static readonly cancelInput = registerStateCallback('audio.cancelInput', (
		{module, cancel, finish}: {module: sceAudio, cancel: () => void, finish: (value: number) => void},
	) => {
		cancel();
		module.analogInput = undefined;
		if (module.inputUsb) module.usbInputSamples = 0;
		else {
			module.analogInputBuffered = false;
			module.inputSamples = 0;
			module.lastAnalogCaptureEnd = undefined;
		}
		module.inputCapture = null;
		module.inputCancel = undefined;
		const next = module.waitingAnalogCapture;
		module.waitingAnalogCapture = undefined;
		next?.resolve(SceKernelErrors.ERROR_KERNEL_WAIT_DELETE);
		finish(0);
	});
	private static readonly cancelAnalogWait = registerStateCallback('audio.cancelAnalogWait', (
		{module, next}: {module: sceAudio, next: WaitingAnalogCapture},
	) => {
		if (module.waitingAnalogCapture === next) module.waitingAnalogCapture = undefined;
	});
	private static readonly inputReady = registerStateCallback('audio.inputReady', (_unused: undefined) => 0);
	private channels = Array.from({length: 8}, () => new Channel());
	private mixerPhase = 0;
	private mixerBusyUntil = 0;
	private pcmMixerShift = 8;
	private pannedOutputPacing = false;
	private inputInitialized = false;
	private inputLevel?: AnalogInputLevel;
	private inputSamples = 0;
	private analogInputBuffered?: boolean;
	private usbInputSamples?: number;
	private analogInput?: AnalogInputCapture;
	private lastAnalogCaptureEnd?: number;
	private waitingAnalogCapture?: WaitingAnalogCapture;
	private inputCapture: PromiseFast<number> | null = null;
	private inputCancel?: () => void;
	private inputUsb = false;

	constructor(private context: EmulatorContext) {}

	setDriverRunning(running: boolean) {
		const {audio, microphone, moduleManager, threadManager, usb} = this.context;
		audio.driverStopped = true;
		const src = audio.srcChannel;
		const cancelWaits: (() => void)[] = [];
		for (const thread of threadManager.threads.elements) {
			const {waitingObject, waitingPromise, info} = thread;
			if (!waitingPromise || !info) continue;
			if ((src && waitingObject === src) || this.channels.includes(waitingObject) ||
				(waitingObject === this && !this.inputUsb)) {
				if (info.cancel) cancelWaits.push(info.cancel);
				thread.completeWait(waitingPromise, SceKernelErrors.ERROR_KERNEL_WAIT_DELETE);
			}
		}
		for (const cancel of cancelWaits) cancel();
		for (const channel of this.channels) {
			channel.channel?.stop();
			channel.channel = null;
		}
		this.channels = Array.from({length: 8}, () => new Channel());
		audio.releaseSrcChannel();
		moduleManager.getByName('sceVaudio').getInstance(sceVaudio)!.resetSrcReservation();
		this.inputInitialized = false;
		this.inputLevel = undefined;
		this.usbInputSamples ??= this.getUsbInputLength();
		this.analogInputBuffered = false;
		this.inputSamples = 0;
		this.lastAnalogCaptureEnd = undefined;
		if (!this.inputUsb) {
			this.inputCancel?.();
			this.inputCancel = undefined;
			this.inputCapture = null;
			this.analogInput = undefined;
			this.waitingAnalogCapture = undefined;
			if (!usb?.microphoneSessionActive) microphone?.release('audio');
		}
		this.mixerPhase = this.mixerBusyUntil = 0;
		if (running) {
			audio.outputFrequency = 44100;
			this.pcmMixerShift = 8;
			this.pannedOutputPacing = false;
			audio.driverStopped = false;
		}
		return 0;
	}

	private isValidChannel(channelId: number) {
		return (channelId >= 0 && channelId < this.channels.length);
	}

	private isPcmCountValid(sampleCount: number) {
		return sampleCount > 0 && sampleCount <= 65472 && (sampleCount & 63) === 0;
	}

	private reserveChannel(channel: Channel, sampleCount: number, format: AudioFormat) {
		channel.allocated = true;
		channel.sampleCount = sampleCount;
		channel.format = format;
		channel.nullSamples = channel.leftVolume = channel.rightVolume = 0;
		this.startChannel(channel);
	}

	private startChannel(channel: Channel) {
		if (!channel.channel) {
			channel.channel = this.context.audio.createChannel(true);
			channel.channel.start();
		}
		return channel.channel;
	}

	private stopUnreservedChannel(channel: Channel) {
		const driver = channel.channel;
		if (!driver) return;
		const clock = this.context.threadManager.clock;
		const deadline = channel.bufferEnd + (channel.blockTime ?? defaultMixerBlockTime);
		const stop = sceAudio.stopDriver({channel, driver, deadline});
		if (!channel.bufferSamples || deadline <= clock.microseconds) stop();
		else clock.schedule(deadline - clock.microseconds, stop);
	}

	private findFreeChannel() {
		const now = this.context.threadManager.clock.microseconds;
		for (let index = this.channels.length - 1; index >= 0; index--) {
			if (!this.channels[index].allocated && this.channels[index].bufferEnd <= now) return index;
		}
		return -1;
	}

	@nativeFunction(0xA2BEAA6C, 150, {disableInsideInterrupt: true})
	@nativeFunction(0x9DB844C6, 500, {disableInsideInterrupt: true})
	@I32 sceAudioSetFrequency(@I32 frequency: number) {
		if (frequency !== 44100 && frequency !== 48000) return SceKernelErrors.ERROR_AUDIO_INVALID_FREQUENCY;
		const audio = this.context.audio;
		if (audio.driverStopped) return SceKernelErrors.ERROR_AUDIO_CHANNEL_NOT_INIT;
		if (frequency !== audio.outputFrequency) this.mixerPhase = this.context.threadManager.clock.microseconds;
		audio.outputFrequency = frequency;
		return 0;
	}

	setPcmMixerVolumeOffset(offset: number) {
		// The firmware adds eight and uses the low five bits as an arithmetic shift.
		this.pcmMixerShift = (offset + 8) & 31;
		return 0;
	}

	setPannedOutputPacing(enabled: boolean) {
		this.pannedOutputPacing = enabled;
		return 0;
	}

	@nativeFunction(0x01562BA3, 150)
	@U32 sceAudioOutput2Reserve(@I32 sampleCount: number) {
		return this.sceAudioSRCChReserve(sampleCount, 0, 2);
	}

	@nativeFunction(0x38553111, 150)
	@U32 sceAudioSRCChReserve(@I32 sampleCount: number, @I32 frequency: number, @I32 channels: number) {
		const audio = this.context.audio;
		if (audio.driverStopped) return SceKernelErrors.ERROR_AUDIO_CHANNEL_NOT_INIT;
		if (channels === 4) return SceKernelErrors.ERROR_AUDIO_SRC_FORMAT_4;
		if (channels !== 2) return SceKernelErrors.ERROR_INVALID_SIZE;
		sampleCount &= 0x7FFFFFFF;
		if (sampleCount < 17 || sampleCount > 4111) return SceKernelErrors.ERROR_INVALID_SIZE;
		if (!isValidSrcFrequency(frequency)) return SceKernelErrors.ERROR_AUDIO_INVALID_FREQUENCY;
		if (audio.srcChannel) return SceKernelErrors.ERROR_AUDIO_CHANNEL_ALREADY_RESERVED;
		audio.reserveSrcChannel(sampleCount, frequency);
		return 0;
	}

	@nativeFunction(0x43196845, 150)
	@U32 sceAudioOutput2Release() {
		const audio = this.context.audio;
		const channel = audio.getSrcChannel(this.context.threadManager.clock.microseconds);
		if (!channel) return SceKernelErrors.ERROR_AUDIO_CHANNEL_NOT_RESERVED;
		if (channel.queuedUntil.length) return SceKernelErrors.ERROR_AUDIO_CHANNEL_ALREADY_RESERVED;
		audio.releaseSrcChannel();
		return 0;
	}

	@nativeFunction(0x5C37C0AE, 150)
	@U32 sceAudioSRCChRelease() {
		return this.sceAudioOutput2Release();
	}

	@nativeFunction(0x63F2889C, 150)
	@U32 sceAudioOutput2ChangeLength(@I32 sampleCount: number) {
		if (sampleCount < 17 || sampleCount > 4111) return SceKernelErrors.ERROR_AUDIO_OUTPUT_SAMPLE_DATA_SIZE_NOT_ALIGNED;
		const channel = this.context.audio.srcChannel;
		if (!channel) return SceKernelErrors.ERROR_AUDIO_CHANNEL_NOT_RESERVED;
		channel.sampleCount = sampleCount;
		return 0;
	}

	@nativeFunction(0x2D53F36E, 150)
	@U32 sceAudioOutput2OutputBlocking(@U32 volume: number, @PTR buffer: Stream | null, @THREAD thread: Thread) {
		if (volume > 0xFFFFF) return SceKernelErrors.ERROR_AUDIO_INVALID_VOLUME;
		return outputSrc(this.context.audio, volume, buffer, thread);
	}

	@nativeFunction(0xE0727056, 150)
	@U32 sceAudioSRCOutputBlocking(@U32 volume: number, @PTR buffer: Stream | null, @THREAD thread: Thread) {
		return this.sceAudioOutput2OutputBlocking(volume, buffer, thread);
	}

	@nativeFunction(0x647CEF33, 150)
	@U32 sceAudioOutput2GetRestSample() {
		const channel = this.context.audio.getSrcChannel(this.context.threadManager.clock.microseconds);
		if (!channel) return SceKernelErrors.ERROR_AUDIO_CHANNEL_NOT_RESERVED;
		return channel.queuedUntil.length * channel.sampleCount;
	}

    @nativeFunction(0xB011922F, 150, {disableInsideInterrupt: true})
    @U32 sceAudioGetChannelRestLength(@I32 channelId: number) {
		return this.getRestLength(channelId, false);
    }

	private getRestLength(channelId: number, includeNullSamples: boolean) {
		if (!this.isValidChannel(channelId)) return SceKernelErrors.ERROR_AUDIO_INVALID_CHANNEL;
		const channel = this.channels[channelId];
		const now = this.context.threadManager.clock.microseconds;
		const blocks = Math.ceil(channel.bufferSamples / mixerBlockSize);
		const remainingBlocks = Math.max(0, Math.ceil((channel.bufferEnd - now) / (channel.blockTime ?? defaultMixerBlockTime) - 1e-10));
		const remaining = Math.max(0, channel.bufferSamples - Math.max(0, blocks - remainingBlocks) * mixerBlockSize);
		return remaining + (channel.waiting ? channel.sampleCount : 0) + (includeNullSamples ? channel.nullSamples : 0);
	}

    @nativeFunction(0x5EC81C55, 150)
    @U32 sceAudioChReserve(@I32 channelId: number, @I32 sampleCount: number, @I32 format: AudioFormat) {
		if (this.context.audio.driverStopped) return SceKernelErrors.ERROR_AUDIO_CHANNEL_NOT_INIT;
		if (channelId < 0) {
			channelId = this.findFreeChannel();
			if (channelId < 0) return SceKernelErrors.ERROR_AUDIO_NO_CHANNELS_AVAILABLE;
		}
		const channel = this.channels[channelId];
		if (!channel || channel.allocated) return SceKernelErrors.ERROR_AUDIO_INVALID_CHANNEL;
		if (!this.isPcmCountValid(sampleCount)) return SceKernelErrors.ERROR_AUDIO_OUTPUT_SAMPLE_DATA_SIZE_NOT_ALIGNED;
		if (format !== AudioFormat.Stereo && format !== AudioFormat.Mono) return SceKernelErrors.ERROR_AUDIO_INVALID_FORMAT;
		this.reserveChannel(channel, sampleCount, format);
		return channelId;
	}
	
	private getChannelById(id: number) {
		return this.channels[id];
	}

	@nativeFunction(0x6FC46853, 150)
    @U32 sceAudioChRelease(@I32 channelId: number) {
		if (!this.isValidChannel(channelId)) return SceKernelErrors.ERROR_AUDIO_INVALID_CHANNEL;
		const channel = this.getChannelById(channelId);
		if (!channel.allocated) return SceKernelErrors.ERROR_AUDIO_CHANNEL_NOT_RESERVED;
		if (channel.waiting) return SceKernelErrors.ERROR_AUDIO_CHANNEL_BUSY;
		channel.allocated = false;
		channel.sampleCount = channel.nullSamples = 0;
		this.stopUnreservedChannel(channel);
		return 0;
	}

	@nativeFunction(0x95FD0C2D, 150)
    @U32 sceAudioChangeChannelConfig(@I32 channelId: number, @I32 format: AudioFormat) {
		if (!this.isValidChannel(channelId)) return SceKernelErrors.ERROR_AUDIO_INVALID_CHANNEL;
        const channel = this.getChannelById(channelId);
		if (channel.waiting || channel.bufferEnd > this.context.threadManager.clock.microseconds) {
			return SceKernelErrors.ERROR_AUDIO_CHANNEL_BUSY;
		}
		if (!channel.allocated) return SceKernelErrors.ERROR_AUDIO_CHANNEL_NOT_RESERVED;
		if (format !== AudioFormat.Stereo && format !== AudioFormat.Mono) return SceKernelErrors.ERROR_AUDIO_INVALID_FORMAT;
        channel.format = format;
		return 0;
	}

	@nativeFunction(0xCB2E439E, 150)
    @U32 sceAudioSetChannelDataLen(@I32 channelId: number, @I32 sampleCount: number) {
		if (!this.isValidChannel(channelId)) return SceKernelErrors.ERROR_AUDIO_INVALID_CHANNEL;
		if (!this.isPcmCountValid(sampleCount)) return SceKernelErrors.ERROR_AUDIO_OUTPUT_SAMPLE_DATA_SIZE_NOT_ALIGNED;
        const channel = this.getChannelById(channelId);
		if (channel.waiting) return SceKernelErrors.ERROR_AUDIO_CHANNEL_BUSY;
		if (!channel.allocated) return SceKernelErrors.ERROR_AUDIO_CHANNEL_NOT_INIT;
        channel.sampleCount = sampleCount;
		return 0;
	}
	
	private queuePcm(channel: Channel, leftVolume: number, rightVolume: number, buffer: Stream | null,
		thread: Thread, count = channel.sampleCount) {
		const samples = count * channel.numberOfChannels;
		if (buffer && buffer.available < samples * 2) return SceKernelErrors.ERROR_INVALID_POINTER;
		if (leftVolume >= 0) channel.leftVolume = leftVolume;
		if (rightVolume >= 0) channel.rightVolume = rightVolume;
		channel.nullSamples = buffer ? 0 : count;
		const clock = thread.manager.clock;
		const now = clock.microseconds;
		if (!buffer) {
			channel.bufferEnd = now;
			channel.bufferSamples = 0;
			if (this.channels.every(other => other.bufferEnd <= now)) this.mixerBusyUntil = now;
			return count;
		}

		const frequency = this.context.audio.outputFrequency;
		const mixerBlockTime = mixerBlockSize * 1000000 / frequency;
		let firstBlock: number;
		if (now >= this.mixerBusyUntil) {
			// Starting the mixer reads one 64-sample block immediately.
			clock.advance(25000);
			this.mixerPhase = firstBlock = clock.microseconds;
		} else {
			firstBlock = this.mixerPhase + (Math.floor((now - this.mixerPhase) / mixerBlockTime + 1e-10) + 1) * mixerBlockTime;
		}
		channel.bufferEnd = firstBlock + (Math.ceil(count / mixerBlockSize) - 1) * mixerBlockTime;
		channel.bufferSamples = count;
		channel.blockTime = mixerBlockTime;
		this.mixerBusyUntil = Math.max(this.mixerBusyUntil, channel.bufferEnd + mixerBlockTime);
		const driver = this.startChannel(channel);
		driver.frequency = frequency;
		const pcm = buffer.slice().readInt16Array(samples);
		const shift = this.pcmMixerShift ?? 8;
		const channels = channel.numberOfChannels;
		if (shift === 8) {
			void driver.playAsync(channels, pcm,
				MathUtils.clamp01(channel.leftVolume / 32768), MathUtils.clamp01(channel.rightVolume / 32768));
		} else {
			const stereo = new Int16Array(count * 2);
			for (let frame = 0, sample = 0; frame < count; frame++, sample += channels) {
				const left = (pcm[sample] * channel.leftVolume) >> 7;
				const right = (pcm[sample + channels - 1] * channel.rightVolume) >> 7;
				stereo[frame * 2] = MathUtils.clamp(left >> shift, -32768, 32767);
				stereo[frame * 2 + 1] = MathUtils.clamp(right >> shift, -32768, 32767);
			}
			void driver.playAsync(2, stereo, 1, 1);
		}
		return count;
	}

	private finishPcmOutput(thread: Thread, result: number, paced?: boolean) {
		if (!paced || !this.pannedOutputPacing || thread.state.insideInterrupt ||
			!thread.manager.dispatchEnabled || !thread.state.IC) return result;
		// Firmware ignores the delay's result and returns the completed audio result.
		return thread.delayThread(3000, AcceptCallbacks.NO, result);
	}

	private outputPcm(channelId: number, leftVolume: number, rightVolume: number, buffer: Stream | null,
		thread: Thread, blocking: boolean, paced = false) {
		if (leftVolume > 0xFFFF || rightVolume > 0xFFFF) return SceKernelErrors.ERROR_AUDIO_INVALID_VOLUME;
		if (!this.isValidChannel(channelId)) return SceKernelErrors.ERROR_AUDIO_INVALID_CHANNEL;
		const channel = this.getChannelById(channelId);
		if (!channel.allocated) return this.finishPcmOutput(thread, SceKernelErrors.ERROR_AUDIO_CHANNEL_NOT_INIT, paced);
		const clock = thread.manager.clock;
		const delay = channel.bufferEnd - clock.microseconds;
		if (delay <= 0 && !channel.waiting) {
			const result = this.queuePcm(channel, leftVolume, rightVolume, buffer, thread);
			return this.finishPcmOutput(thread, result, paced);
		}
		if (!blocking || channel.waiting) return this.finishPcmOutput(thread, SceKernelErrors.ERROR_AUDIO_CHANNEL_BUSY, paced);
		if (thread.state.insideInterrupt) return SceKernelErrors.ERROR_KERNEL_CANNOT_BE_CALLED_FROM_INTERRUPT;
		if (!thread.manager.dispatchEnabled || !thread.state.IC) return SceKernelErrors.ERROR_KERNEL_WAIT_CAN_NOT_WAIT;
		// A drain submitted before the first mixer interrupt can hand off that block immediately.
		const blocks = Math.ceil(channel.bufferSamples / mixerBlockSize);
		const wait = buffer ? delay : Math.max(0, Math.min(delay, (blocks - 1) * (channel.blockTime ?? defaultMixerBlockTime)));

		channel.waiting = true;
		let resolve!: (value: number) => void;
		const promise = new PromiseFast<number>(finish => { resolve = finish; });
		const cancel = clock.schedule(wait, sceAudio.finishOutput({module: this, channel, leftVolume, rightVolume, buffer, thread, promise, resolve, paced}));
		return new WaitingThreadInfo('sceAudioOutputBlocking', channel, promise, AcceptCallbacks.NO, Compensate.NO,
			cancelAudioWait({cancel, channel}));
	}

	@nativeFunction(0x13F592BC, 150)
	@U32 sceAudioOutputPannedBlocking(@I32 channelId: number, @I32 leftVolume: number, @I32 rightVolume: number,
		@PTR buffer: Stream | null, @THREAD thread: Thread) {
		if (leftVolume < 0 || rightVolume < 0) return SceKernelErrors.ERROR_AUDIO_INVALID_VOLUME;
		return this.outputPcm(channelId, leftVolume, rightVolume, buffer, thread, true, channelId === 5 || channelId === 6);
	}

	@nativeFunction(0x136CAF51, 150)
	@U32 sceAudioOutputBlocking(@I32 channelId: number, @I32 volume: number, @PTR buffer: Stream | null, @THREAD thread: Thread) {
		return this.outputPcm(channelId, volume, volume, buffer, thread, true);
	}

	@nativeFunction(0x8C1009B2, 150)
	@U32 sceAudioOutput(@I32 channelId: number, @I32 volume: number, @PTR buffer: Stream | null, @THREAD thread: Thread) {
		return this.outputPcm(channelId, volume, volume, buffer, thread, false);
	}

	@nativeFunction(0xE2D56B2D, 150)
	@U32 sceAudioOutputPanned(@I32 channelId: number, @I32 leftVolume: number, @I32 rightVolume: number,
		@PTR buffer: Stream | null, @THREAD thread: Thread) {
		return this.outputPcm(channelId, leftVolume, rightVolume, buffer, thread, false);
	}

	@nativeFunction(0xB7E1D8E7, 150)
    @U32 sceAudioChangeChannelVolume(@I32 channelId: number, @I32 volumeLeft: number, @I32 volumeRight: number) {
		if (volumeLeft > 0xFFFF || volumeRight > 0xFFFF) return SceKernelErrors.ERROR_AUDIO_INVALID_VOLUME;
		if (!this.isValidChannel(channelId)) return SceKernelErrors.ERROR_AUDIO_INVALID_CHANNEL;
		const channel = this.getChannelById(channelId);
		if (volumeLeft >= 0) channel.leftVolume = volumeLeft;
		if (volumeRight >= 0) channel.rightVolume = volumeRight;
		return 0;
	}

	@nativeFunction(0x41EFADE7, 150)
	@I32 sceAudioOneshotOutput(@I32 channelId: number, @I32 count: number, @I32 format: AudioFormat,
		@U32 leftVolume: number, @U32 rightVolume: number, @PTR buffer: Stream | null, @THREAD thread: Thread) {
		if (this.context.audio.driverStopped) return SceKernelErrors.ERROR_AUDIO_CHANNEL_NOT_INIT;
		if (leftVolume > 0xFFFF || rightVolume > 0xFFFF) return SceKernelErrors.ERROR_AUDIO_INVALID_VOLUME;
		if (channelId < 0) {
			channelId = this.findFreeChannel();
			if (channelId < 0) return SceKernelErrors.ERROR_AUDIO_NO_CHANNELS_AVAILABLE;
		}
		const channel = this.channels[channelId];
		if (!channel || channel.allocated) return SceKernelErrors.ERROR_AUDIO_INVALID_CHANNEL;
		if (count <= 0) return SceKernelErrors.ERROR_AUDIO_OUTPUT_SAMPLE_DATA_SIZE_NOT_ALIGNED;
		if (format !== AudioFormat.Stereo && format !== AudioFormat.Mono) return SceKernelErrors.ERROR_AUDIO_INVALID_FORMAT;
		const channels = format === AudioFormat.Stereo ? 2 : 1;
		if (buffer && buffer.available < count * channels * 2) return SceKernelErrors.ERROR_INVALID_POINTER;
		channel.format = format;
		const result = this.queuePcm(channel, leftVolume, rightVolume, buffer, thread, count);
		if (result !== count) return result;
		if (!buffer) channel.bufferEnd = channel.bufferSamples = 0;
		this.stopUnreservedChannel(channel);
		return channelId;
	}

	@nativeFunction(0xE9D97901, 150, {disableInsideInterrupt: true})
    @U32 sceAudioGetChannelRestLen(@I32 channelId: number) {
		return this.getRestLength(channelId, true);
	}

	@nativeFunction(0x7DE61688, 150)
	@I32 sceAudioInputInit(@I32 target: number, @I32 gain: number, @I32 noiseGate: number, @THREAD thread: Thread) {
		if (this.context.audio.driverStopped) return SceKernelErrors.ERROR_NOT_INITIALIZED;
		this.inputLevel = configureAnalogInputLevel(target, gain, noiseGate, 0, 3, 2);
		this.inputInitialized = true;
		return thread.delay(3000, AcceptCallbacks.NO);
	}

	@nativeFunction(0xE926D3FB, 150)
	@I32 sceAudioInputInitEx(@PTR params: Stream | null) {
		if (this.context.audio.driverStopped) return SceKernelErrors.ERROR_NOT_INITIALIZED;
		if (!params || params.available < 24) return SceKernelErrors.ERROR_INVALID_POINTER;
		this.inputLevel = configureAnalogInputLevel(params.readInt32(), params.readInt32(), params.readInt32(),
			params.readInt32(), params.readInt32(), params.readInt32());
		this.inputInitialized = true;
		return 0;
	}

	@nativeFunction(0x6D4BEC68, 150)
	@I32 sceAudioInput(@I32 count: number, @I32 frequency: number, @U32 address: number, @THREAD thread: Thread) {
		return this.captureInput(count, frequency, address, thread);
	}

	@nativeFunction(0x086E5895, 150)
	@I32 sceAudioInputBlocking(@I32 count: number, @I32 frequency: number, @U32 address: number, @THREAD thread: Thread) {
		// Firmware waits for the previous ADC transfer before starting this one.
		if (!this.activeAnalogInput || !this.hasAnalogInputBuffer || this.waitingAnalogCapture) {
			const result = this.captureInput(count, frequency, address, thread);
			// The PSP also offers the scheduler a turn when an idle capture starts successfully.
			if ((result | 0) > 0 && !thread.state.insideInterrupt && thread.state.IC &&
				thread.manager.dispatchEnabled && thread.manager.needsRotation(thread)) {
				thread.manager.rotateReadyQueue(thread, thread.priority);
				return thread.rescheduleAfterWake(true, result);
			}
			return result;
		}
		return this.waitForAnalogInput(thread, {address, count, frequency});
	}

	private waitForAnalogInput(thread: Thread, request?: AnalogInputRequest) {
		if (thread.state.insideInterrupt) return SceKernelErrors.ERROR_KERNEL_CANNOT_BE_CALLED_FROM_INTERRUPT;
		if (!thread.manager.dispatchEnabled || !thread.state.IC) return SceKernelErrors.ERROR_KERNEL_WAIT_CAN_NOT_WAIT;
		let resolve!: (value: number) => void;
		const promise = new PromiseFast<number>(finish => { resolve = finish; });
		const waiter = {thread, promise, resolve};
		const next = this.waitingAnalogCapture = request ? {...waiter, ...request} : waiter;
		return new WaitingThreadInfo(request ? 'sceAudioInputBlocking' : 'sceAudioWaitInputEnd', this, promise, AcceptCallbacks.NO, Compensate.NO,
			sceAudio.cancelAnalogWait({module: this, next}));
	}

	private get activeAnalogInput() { return !this.inputUsb && this.inputCapture !== null; }

	private get hasAnalogInputBuffer() {
		// Before the input paths had independent counters, snapshots only stored the last capture.
		return this.analogInputBuffered ?? (!this.inputUsb && (this.inputCapture !== null || this.inputSamples !== 0));
	}

	@nativeFunction(0xA633048E, 150)
	@I32 sceAudioPollInputEnd() {
		if (!this.inputInitialized) return SceKernelErrors.ERROR_NOT_INITIALIZED;
		return Number(this.activeAnalogInput && this.hasAnalogInputBuffer);
	}

	@nativeFunction(0x87B2E651, 150)
	@I32 sceAudioWaitInputEnd(@THREAD thread: Thread) {
		if (!this.hasAnalogInputBuffer) return SceKernelErrors.ERROR_NOT_INITIALIZED;
		if (this.waitingAnalogCapture) return SceKernelErrors.ERROR_AUDIO_INPUT_BUSY;
		return this.activeAnalogInput ? this.waitForAnalogInput(thread) : 0;
	}

	@nativeFunction(0xA708C6A6, 150)
	@I32 sceAudioGetInputLength() {
		if (!this.hasAnalogInputBuffer) return SceKernelErrors.ERROR_NOT_INITIALIZED;
		const input = this.analogInput;
		if (input) {
			const elapsed = this.context.threadManager.clock.microseconds - input.startedAt;
			// The driver copies 64 native frames per DMA block, then downsamples.
			const blocks = Math.floor(elapsed / defaultMixerBlockTime);
			const samples = blocks * mixerBlockSize * input.frequency / nativeAudioRate;
			this.publishAnalogInput(Math.min(input.count, samples));
		}
		return this.inputSamples;
	}

	private publishAnalogInput(samples: number) {
		const input = this.analogInput;
		if (!input || samples <= this.inputSamples) return;
		const address = this.hasAnalogInputBuffer ? input.address + this.inputSamples * 2 : 0;
		this.writeInputSamples(address, samples - this.inputSamples, input.frequency, input.level, true);
		this.inputSamples = samples;
	}

	private writeInputSamples(address: number, count: number, frequency?: number, level?: AnalogInputLevel, analog = false) {
		const {memory, microphone} = this.context;
		microphone?.offer();
		if (microphone?.connected && frequency) {
			// The analog driver averages consecutive 44.1 kHz PCM frames to make each guest sample.
			const framesPerSample = analog ? nativeAudioRate / frequency : 1;
			const adjustLevel = level && adjustAnalogInputLevel(level, frequency * framesPerSample);
			microphone.writePcm(address ? memory.getPointerStream(address, count * 2) : null,
				count, frequency, adjustLevel, framesPerSample, analog);
		} else if (address) {
			memory.memset(address, 0, count * 2);
		}
	}

	private captureInput(count: number, frequency: number, address: number, thread: Thread): number {
		if (!this.inputInitialized) return SceKernelErrors.ERROR_NOT_INITIALIZED;
		if (count <= 0 || (count & 63) !== 0) return SceKernelErrors.ERROR_AUDIO_OUTPUT_SAMPLE_DATA_SIZE_NOT_ALIGNED;
		if (frequency !== 44100 && frequency !== 22050 && frequency !== 11025) return SceKernelErrors.ERROR_AUDIO_INVALID_FREQUENCY;
		if (!address) {
			this.analogInputBuffered = false;
			return 0;
		}
		return this.startInputCapture(count, frequency, address, thread, false, false, this.inputLevel);
	}

	captureUsbInput(count: number, frequency: number, address: number, thread: Thread, blocking: boolean, inputLevel?: AnalogInputLevel) {
		if (!this.context.memory.isValidAddress(address)) return -1;
		if (count <= 0 || count > 0x100000 || (count & 63) !== 0) return SceKernelErrors.ERROR_USBMIC_INVALID_MAX_SAMPLES;
		if (frequency !== 44100 && frequency !== 22050 && frequency !== 11025) return SceKernelErrors.ERROR_USBMIC_INVALID_SAMPLERATE;
		return this.startInputCapture(count, frequency, address, thread, blocking, true, inputLevel);
	}

	getUsbInputLength() { return this.usbInputSamples ?? (this.inputUsb ? this.inputSamples : 0); }

	pollUsbInputEnd() { return Number(this.inputUsb && this.inputCapture !== null); }

	waitUsbInputEnd() {
		if (!this.inputUsb || !this.inputCapture) return 0;
		return new WaitingThreadInfo('sceUsbMicWaitInputEnd', this, this.inputCapture.thenFast(sceAudio.inputReady(undefined)), AcceptCallbacks.NO);
	}

	private startInputCapture(count: number, frequency: number, address: number, thread: Thread, blocking: false,
		usb: boolean, inputLevel?: AnalogInputLevel): number;
	private startInputCapture(count: number, frequency: number, address: number, thread: Thread, blocking: boolean,
		usb: boolean, inputLevel?: AnalogInputLevel): number | WaitingThreadInfo<number>;
	private startInputCapture(count: number, frequency: number, address: number, thread: Thread, blocking: boolean,
		usb: boolean, inputLevel?: AnalogInputLevel) {
		const memory = this.context.memory;
		const size = count * 2;
		if (!memory.isValidAddress(address) || memory.availableAfterAddress(address) < size) return -1;
		if (this.inputCapture) return !usb && !this.inputUsb ? SceKernelErrors.ERROR_AUDIO_INPUT_BUSY : SceKernelErrors.ERROR_AUDIO_CHANNEL_BUSY;
		if (blocking && thread.state.insideInterrupt) return SceKernelErrors.ERROR_KERNEL_CANNOT_BE_CALLED_FROM_INTERRUPT;
		if (blocking && (!thread.manager.dispatchEnabled || !thread.state.IC)) return SceKernelErrors.ERROR_KERNEL_WAIT_CAN_NOT_WAIT;

		this.context.microphone?.offer();
		let finish!: (value: number) => void;
		const capture = new PromiseFast<number>(resolve => { finish = resolve; });
		if (usb) {
			this.analogInputBuffered ??= this.hasAnalogInputBuffer;
			this.usbInputSamples = 0;
		} else {
			const idle = thread.manager.clock.microseconds - (this.lastAnalogCaptureEnd ?? -Infinity);
			this.context.microphone?.beginCapture(idle);
			this.usbInputSamples ??= this.getUsbInputLength();
			this.analogInputBuffered = true;
			this.inputSamples = 0;
			this.analogInput = {count, address, frequency, level: inputLevel, startedAt: thread.manager.clock.microseconds};
		}
		const cancel = thread.manager.clock.schedule(count * 1000000 / frequency,
			sceAudio.finishInput({module: this, count, address, frequency, thread, blocking, capture, finish, inputLevel}));
		this.inputUsb = usb;
		this.inputCancel = cancel;
		this.inputCapture = capture;
		if (!blocking) return count;
		return new WaitingThreadInfo('sceAudioInputBlocking', this, capture, AcceptCallbacks.NO, Compensate.NO,
			sceAudio.cancelInput({module: this, cancel, finish}));
	}
}

export class sceAudio_driver {
	constructor(private context: EmulatorContext) {}
	private get audio() { return this.context.moduleManager.getByName('sceAudio').getInstance(sceAudio)!; }

	@nativeFunction(0x80F1F7E0, 150, {disableInsideInterrupt: true})
	@nativeFunction(0x22E4FB37, 660, {disableInsideInterrupt: true})
	@I32 sceAudioInit() { return this.audio.setDriverRunning(true); }

	@nativeFunction(0x210567F7, 150, {disableInsideInterrupt: true})
	@nativeFunction(0x4A7F9E9D, 660, {disableInsideInterrupt: true})
	@I32 sceAudioEnd() { return this.audio.setDriverRunning(false); }

	@nativeFunction(0x927AC32B, 150, {disableInsideInterrupt: true})
	@nativeFunction(0xF86DFDD6, 660, {disableInsideInterrupt: true})
	@I32 sceAudioSetVolumeOffset(@I32 offset: number) {
		return this.audio.setPcmMixerVolumeOffset(offset);
	}

	@nativeFunction(0xFF298CE7, 660)
	@I32 sceAudio_driver_FF298CE7(@I32 enabled: number) { return this.audio.setPannedOutputPacing(enabled !== 0); }
}

export class sceUsbMic {
	private inputLevel?: AnalogInputLevel;

	constructor(private context: EmulatorContext) {}

	private get audio() { return this.context.moduleManager.getByName('sceAudio').getInstance(sceAudio)!; }

	@nativeFunction(0xB8E536EB, 270)
	@I32 sceUsbMicInputInit(@I32 _reserved1: number, @I32 gain: number, @I32 _reserved2: number) {
		return this.setInputGain((gain << 16) >> 16);
	}

	@nativeFunction(0x45310F07, 270)
	@I32 sceUsbMicInputInitEx(@U32 address: number, @THREAD thread: Thread) {
		if (!this.context.usb?.microphoneDriverStarted) return SceKernelErrors.ERROR_USBMIC_NOT_STARTED;
		const {memory} = this.context;
		const parameterSize = 24;
		if (!address || (address & 1) || (!thread.isKernelMode && address + parameterSize >= 0x80000000) ||
			!memory.isValidRange(address, parameterSize)) return SceKernelErrors.ERROR_USBMIC_PRIV_REQUIRED;
		// The USB driver packs the low halfword of each of six slots for the device.
		// The second halfword is the gain shared with the basic initializer.
		return this.setInputGain(memory.lh(address + 4));
	}

	private setInputGain(gain: number) {
		// Treat gain as dB and model the TalkMan microphone's WM8950 PGA range.
		const steps = MathUtils.clamp(Math.trunc(gain / 0.75), -16, 47);
		this.inputLevel = {gain: 10 ** (steps * 0.75 / 20)};
		return 0;
	}

	@nativeFunction(0x06128E42, 150)
	@I32 sceUsbMicPollInputEnd() { return this.audio.pollUsbInputEnd(); }

	@nativeFunction(0x2E6DCDCD, 150)
	@I32 sceUsbMicInputBlocking(@I32 count: number, @I32 frequency: number, @U32 address: number, @THREAD thread: Thread) {
		return this.audio.captureUsbInput(count, frequency, address, thread, true, this.inputLevel);
	}

	@nativeFunction(0x5F7F368D, 150)
	@I32 sceUsbMicInput(@I32 count: number, @I32 frequency: number, @U32 address: number, @THREAD thread: Thread) {
		return this.audio.captureUsbInput(count, frequency, address, thread, false, this.inputLevel);
	}

	@nativeFunction(0x63400E20, 150)
	@I32 sceUsbMicGetInputLength() { return this.audio.getUsbInputLength(); }

	@nativeFunction(0xF899001C, 150, {disableInsideInterrupt: true})
	@I32 sceUsbMicWaitInputEnd(@THREAD thread: Thread) {
		if (!thread.manager.dispatchEnabled || !thread.state.IC) return SceKernelErrors.ERROR_KERNEL_WAIT_CAN_NOT_WAIT;
		const wait = this.audio.waitUsbInputEnd();
		return wait === 0 ? thread.delay(100, AcceptCallbacks.NO) : wait;
	}
}

export class sceAudioRouting {
	private mode = 0;
	private volumeMode = 0;

	@nativeFunction(0x39240E7D, 150)
	@I32 sceAudioRoutingGetMode() {
		return this.mode;
	}

	@nativeFunction(0x28235C56, 150)
	@I32 sceAudioRoutingGetVolumeMode() {
		return this.volumeMode;
	}

	@nativeFunction(0x36FD8AA9, 150)
	@I32 sceAudioRoutingSetMode(@I32 mode: number) {
		if (mode < 0 || mode > 3) return SceKernelErrors.ERROR_AUDIO_ROUTING_INVALID_MODE;
		const previous = this.mode;
		this.mode = mode;
		return previous;
	}

	@nativeFunction(0xBB548475, 150)
	@I32 sceAudioRoutingSetVolumeMode(@I32 mode: number) {
		if (mode < 0 || mode > 1) return SceKernelErrors.ERROR_AUDIO_ROUTING_INVALID_MODE;
		this.volumeMode = mode;
		return 0;
	}
}

enum AudioFormat {
	Stereo = 0x00,
	Mono = 0x10,
}

class Channel {
	allocated: boolean = false;
	sampleCount = 0;
	format: AudioFormat = AudioFormat.Stereo;
	channel: PspAudioChannel|null = null;
	bufferEnd = 0;
	bufferSamples = 0;
	blockTime?: number;
	nullSamples = 0;
	waiting = false;
	leftVolume = 0;
	rightVolume = 0;

	get numberOfChannels() {
		return (this.format == AudioFormat.Stereo) ? 2 : 1;
	}
}
