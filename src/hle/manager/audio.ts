import {PspAudio, SrcChannel} from "../../core/audio";
import {MathUtils} from "../../global/math";
import {Stream} from "../../global/stream";
import {registerStateCallback} from "../../global/state_callback";
import {AcceptCallbacks, Compensate, PromiseFast, WaitingThreadInfo} from "../../global/utils";
import {SceKernelErrors} from "../SceKernelErrors";
import {Thread} from "./thread";

const finishSrc = registerStateCallback('audio.finishSrc', (
    {channel, audio, thread, result, promise, resolve}: {channel: SrcChannel, audio: PspAudio,
        thread: Thread, result: number, promise: PromiseFast<number>, resolve: (value: number) => void},
) => {
    channel.waiting = false;
    const active = audio.getSrcChannel(thread.manager.clock.microseconds);
    const status = active === channel ? result : SceKernelErrors.ERROR_AUDIO_CHANNEL_NOT_RESERVED;
    if (active === channel) channel.completion = false;
    thread.completeWait(promise, status);
    resolve(status);
});

export const cancelAudioWait = registerStateCallback('audio.cancelWait', (
    {cancel, channel}: {cancel: () => void, channel: {waiting: boolean}},
) => {
    cancel();
    channel.waiting = false;
});

type SrcPcmFilter = (samples: Int16Array, frequency: number, channelId: number) => Int16Array;

function queueSrc(audio: PspAudio, channel: SrcChannel, now: number, volume: number, buffer: Stream, filter?: SrcPcmFilter) {
	if (!channel.queuedUntil.length) channel.completion = true;
	const count = channel.sampleCount;
	const frequency = channel.frequency || audio.outputFrequency;
	channel.playbackEnd = Math.max(now, channel.playbackEnd) + count * 1000000 / frequency;
	// The DMA frees a descriptor before the codec finishes playing its last samples.
	channel.queuedUntil.push(channel.playbackEnd - 100);
	if (volume >= 0) channel.volume = volume;
	const gain = MathUtils.clamp01(channel.volume / 32768);
	const samples = buffer.slice().readInt16Array(count * 2);
	void channel.channel.playAsync(2, filter ? filter(samples, frequency, channel.channel.id) : samples, gain, gain);
	return count;
}

export function outputSrc(audio: PspAudio, volume: number, buffer: Stream | null, thread: Thread, filter?: SrcPcmFilter) {
	const clock = thread.manager.clock;
	const queued = audio.getSrcChannel(clock.microseconds)?.queuedUntil.length ?? 0;
	clock.advance(queued >= 2 ? 10000 : 25000);
	const now = clock.microseconds;
	const channel = audio.getSrcChannel(now);
	if (!channel) return SceKernelErrors.ERROR_AUDIO_CHANNEL_NOT_RESERVED;
	if (channel.queuedUntil.length >= 2 || channel.waiting) return SceKernelErrors.ERROR_AUDIO_CHANNEL_BUSY;
	if (buffer && buffer.available < channel.sampleCount * 4) return SceKernelErrors.ERROR_INVALID_POINTER;
	const result = buffer ? queueSrc(audio, channel, now, volume, buffer, filter) : 0;
	// A second drain can arrive after the DMA descriptor was freed, while its final samples are still playing.
	const deadline = channel.queuedUntil[0] ?? channel.playbackEnd;
	if (deadline <= now) return 0;
	if (thread.state.insideInterrupt) return SceKernelErrors.ERROR_KERNEL_CANNOT_BE_CALLED_FROM_INTERRUPT;
	if (!thread.manager.dispatchEnabled || !thread.state.IC) return SceKernelErrors.ERROR_KERNEL_WAIT_CAN_NOT_WAIT;
	if (channel.completion) {
		channel.completion = false;
		return result;
	}

	channel.waiting = true;
	let resolve!: (value: number) => void;
	const promise = new PromiseFast<number>(finish => { resolve = finish; });
	const cancel = clock.schedule(deadline - now, finishSrc({channel, audio, thread, result, promise, resolve}));
	return new WaitingThreadInfo('sceAudioSRCOutputBlocking', channel, promise, AcceptCallbacks.NO, Compensate.NO,
		cancelAudioWait({cancel, channel}));
}
