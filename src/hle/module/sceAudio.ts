import {SceKernelErrors} from '../SceKernelErrors';
import {Stream} from "../../global/stream";
import {waitAsync} from "../../global/async";
import {AcceptCallbacks, PromiseFast, WaitingThreadInfo} from "../../global/utils";
import {MathUtils} from "../../global/math";
import {EmulatorContext} from "../../emu/context";
import {I32, nativeFunction, PTR, U32} from "../utils";
import {isValidSrcFrequency, PspAudioChannel} from "../../core/audio";

export class sceAudio {
	private channels: Channel[] = [];

	constructor(private context: EmulatorContext) {
		for (let n = 0; n < 8; n++) this.channels.push(new Channel(n));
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
		channel.channel = this.context.audio.createChannel();
		channel.channel.start();
	}

	private releaseChannel(channel: Channel) {
		channel.allocated = false;
		channel.channel?.stop();
		channel.channel = null;
	}

	@nativeFunction(0x01562BA3, 150)
	@U32 sceAudioOutput2Reserve(@I32 sampleCount: number) {
		return this.sceAudioSRCChReserve(sampleCount, 0, 2);
	}

	@nativeFunction(0x38553111, 150)
	@U32 sceAudioSRCChReserve(@I32 sampleCount: number, @I32 frequency: number, @I32 channels: number) {
		if (channels === 4) return SceKernelErrors.ERROR_AUDIO_SRC_FORMAT_4;
		if (channels !== 2) return SceKernelErrors.ERROR_INVALID_SIZE;
		sampleCount &= 0x7FFFFFFF;
		if (sampleCount < 17 || sampleCount > 4111) return SceKernelErrors.ERROR_INVALID_SIZE;
		if (!isValidSrcFrequency(frequency)) return SceKernelErrors.ERROR_AUDIO_INVALID_FREQUENCY;
		const audio = this.context.audio;
		if (audio.srcChannel) return SceKernelErrors.ERROR_AUDIO_CHANNEL_ALREADY_RESERVED;
		audio.reserveSrcChannel(sampleCount, frequency);
		return 0;
	}

	@nativeFunction(0x43196845, 150)
	@U32 sceAudioOutput2Release() {
		const audio = this.context.audio;
		if (!audio.srcChannel) return SceKernelErrors.ERROR_AUDIO_CHANNEL_NOT_RESERVED;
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
    @U32 async sceAudioOutput2OutputBlocking(@I32 volume: number, @PTR buffer: Stream) {
        await waitAsync(10)
		return 0
	}

    @nativeFunction(0xB011922F, 150, {disableInsideInterrupt: true})
    @U32 sceAudioGetChannelRestLength(@I32 channelId: number) {
        if (!this.isValidChannel(channelId)) return SceKernelErrors.ERROR_AUDIO_INVALID_CHANNEL;
        const channel = this.getChannelById(channelId);
        return channel.restLength
    }


    @nativeFunction(0x5EC81C55, 150)
    @U32 sceAudioChReserve(@I32 channelId: number, @I32 sampleCount: number, @I32 format: AudioFormat) {
		if (channelId < 0) {
			for (let index = this.channels.length - 1; index >= 0; index--) {
				if (!this.channels[index].allocated) {
					channelId = index;
					break;
				}
			}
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
		this.releaseChannel(channel);
		return 0;
	}

	@nativeFunction(0x95FD0C2D, 150)
    @U32 sceAudioChangeChannelConfig(@I32 channelId: number, @I32 format: AudioFormat) {
		if (!this.isValidChannel(channelId)) return SceKernelErrors.ERROR_AUDIO_INVALID_CHANNEL;
        const channel = this.getChannelById(channelId);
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
		if (!channel.allocated) return SceKernelErrors.ERROR_AUDIO_CHANNEL_NOT_INIT;
        channel.sampleCount = sampleCount;
		return 0;
	}
	
	_sceAudioOutput(channelId: number, leftVolume: number, rightVolume: number, buffer: Stream): any {
		if (!this.isValidChannel(channelId)) return SceKernelErrors.ERROR_AUDIO_INVALID_CHANNEL;
		const channel = this.getChannelById(channelId);
		if (!channel.channel) return SceKernelErrors.ERROR_AUDIO_CHANNEL_NOT_RESERVED;
		if (!buffer) return -1;
		if (buffer.available < channel.totalSampleCount * 2) return SceKernelErrors.ERROR_INVALID_POINTER;
		return channel.channel.playAsync(
			channel.numberOfChannels,
			buffer.readInt16Array(channel.totalSampleCount),
			MathUtils.clamp01(leftVolume / 32768),
			MathUtils.clamp01(rightVolume / 32768)
		);
	}

	@nativeFunction(0x13F592BC, 150)
    @U32 sceAudioOutputPannedBlocking(@I32 channelId: number, @I32 leftVolume: number, @I32 rightVolume: number, @PTR buffer: Stream): any {
        const result = this._sceAudioOutput(channelId, leftVolume, rightVolume, buffer);
        if (!PromiseFast.isPromise(result)) return result;
		return new WaitingThreadInfo('sceAudioOutputPannedBlocking', channelId, result, AcceptCallbacks.NO);
	}

	@nativeFunction(0x136CAF51, 150)
    @U32 sceAudioOutputBlocking(@I32 channelId: number, @I32 volume: number, @PTR buffer: Stream): any {
        return this._sceAudioOutput(channelId, volume, volume, buffer);
		//debugger;
		//return new WaitingThreadInfo('sceAudioOutputBlocking', channel, , AcceptCallbacks.NO);
	}

	@nativeFunction(0x8C1009B2, 150)
    @U32 sceAudioOutput(@I32 channelId: number, @I32 volume: number, @PTR buffer: Stream): any {
        const result = this._sceAudioOutput(channelId, volume, volume, buffer);
        return 0;
	}

	@nativeFunction(0xE2D56B2D, 150)
    @U32 sceAudioOutputPanned(@I32 channelId: number, @I32 leftVolume: number, @I32 rightVolume: number, @PTR buffer: Stream): any {
        const result = this._sceAudioOutput(channelId, leftVolume, rightVolume, buffer);
        return 0;
	}

	@nativeFunction(0xB7E1D8E7, 150)
    @U32 sceAudioChangeChannelVolume(@I32 channelId: number, @I32 volumeLeft: number, @I32 volumeRight: number) {
		console.warn("Not implemented sceAudioChangeChannelVolume");
		return 0;
	}

	@nativeFunction(0xE9D97901, 150, {disableInsideInterrupt: true})
    @U32 sceAudioGetChannelRestLen(@I32 channelId: number) {
		return this.sceAudioGetChannelRestLength(channelId);
	}
}

enum AudioFormat {
	Stereo = 0x00,
	Mono = 0x10,
}

class Channel {
	allocated: boolean = false;
	sampleCount: number = 44100;
	format: AudioFormat = AudioFormat.Stereo;
	channel: PspAudioChannel|null = null;
    restLength: number = 1024

	get totalSampleCount() {
		return this.sampleCount * this.numberOfChannels;
		//return this.sampleCount;
	}

	get numberOfChannels() {
		return (this.format == AudioFormat.Stereo) ? 2 : 1;
	}

	constructor(public id: number) {
	}
}
