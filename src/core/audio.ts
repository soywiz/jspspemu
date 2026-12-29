import "../emu/global"
import {PromiseFast, Signal1, SignalPromise, SortedSet} from "../global/utils";
import {Component} from "./component";

export class Sample {
	constructor(public left: number, public right: number) {
	}

	set(left: number, right: number) {
		this.left = left;
		this.right = right;
		return this;
	}

	scale(leftScale: number, rightScale: number) {
		this.left *= leftScale;
		this.right *= rightScale;
	}

	addScaled(sample: Sample, leftScale: number, rightScale: number) {
		this.left += sample.left * leftScale;
		this.right += sample.right * rightScale;
	}

	GetNextSample() {
	}
}

export class PspAudioChannel {
	frequency = 44100;

	constructor(public id: number, public audio: PspAudio, readonly clocked = false) {
	}

	start() {
		this.audio.playingChannels.add(this);
		this.audio.onStart.dispatch(this.id);
	}

	stop() {
		this.audio.playingChannels.delete(this);
		this.audio.onStop.dispatch(this.id);
	}

	playAsync(channels: number, data: Int16Array, leftVolume: number, rightVolume: number): Promise<any> {
		return this.audio.onPlayDataAsync.dispatchAsync(this.id, channels, data, leftVolume, rightVolume);
	}
}

const srcFrequencies = new Set([0, 8000, 11025, 12000, 16000, 22050, 24000, 32000, 44100, 48000]);

export function isValidSrcFrequency(frequency: number) {
    return srcFrequencies.has(frequency);
}

export interface SrcChannel {
    channel: PspAudioChannel;
    sampleCount: number;
    frequency: number;
    volume: number;
    queuedUntil: number[];
    playbackEnd: number;
    completion: boolean;
    waiting: boolean;
}

export class PspAudio implements Component {
    //private context: AudioContext = null;
    private lastId: number = 0;
    private configuredOutputFrequency?: number;
    playingChannels = new SortedSet<PspAudioChannel>();
    srcChannel: SrcChannel | null = null;
    driverStopped = false;

    constructor() {
    }

    get outputFrequency() { return this.configuredOutputFrequency ?? 44100; }
    set outputFrequency(value: number) { this.configuredOutputFrequency = value; }

    createChannel(clocked = false) {
        return new PspAudioChannel(this.lastId++, this, clocked);
    }

    reserveSrcChannel(sampleCount: number, frequency: number) {
        const channel = this.createChannel(true);
        this.srcChannel = {
            channel, sampleCount, frequency,
            volume: 0, queuedUntil: [], playbackEnd: 0, completion: false, waiting: false,
        };
        channel.start();
    }

    getSrcChannel(now: number) {
        const channel = this.srcChannel;
        if (channel) {
            while (channel.queuedUntil.length && channel.queuedUntil[0] <= now) {
                channel.queuedUntil.shift();
                channel.completion = true;
            }
        }
        return channel;
    }

    releaseSrcChannel() {
        this.srcChannel?.channel.stop();
        this.srcChannel = null;
    }

    isClockedChannel(id: number) {
        return this.playingChannels.elements.some(channel => channel.id === id && channel.clocked);
    }

    getChannelFrequency(id: number) {
        if (this.srcChannel?.channel.id === id) return this.srcChannel.frequency || this.outputFrequency;
        return this.playingChannels.elements.find(channel => channel.id === id)?.frequency ?? 44100;
    }

    onPlayDataAsync = new SignalPromise<number, number, Int16Array, number, number>();
    onStart = new Signal1<number>();
    onStop = new Signal1<number>();

    register() {
        this.lastId = 0;
        this.configuredOutputFrequency = undefined;
        this.driverStopped = false;
    }

    unregister() {
        this.releaseSrcChannel();
        this.playingChannels.elements.slice().forEach((channel:PspAudioChannel) => {
            channel.stop();
        });
        this.lastId = 0;
        //this.onPlayDataAsync.clear()
        //this.onStart.clear()
        //this.onStop.clear()
    }

    startAsync() {
        this.register()
        return PromiseFast.resolve();
    }

    stopAsync() {
        this.unregister()
        return PromiseFast.resolve();
    }

    frame() {
    }
}

export function convertS16ToF32(channels: number, input: Int16Array, leftVolume: number, rightVolume: number) {
    const output = new Float32Array(input.length * 2 / channels);
    const optimized = leftVolume == 1.0 && rightVolume == 1.0;
    switch (channels) {
        case 2: {
            if (optimized) {
                for (let n = 0; n < output.length; n++) output[n] = input[n] / 32767.0;
            } else {
                for (let n = 0; n < output.length; n += 2) {
                    output[n + 0] = (input[n + 0] / 32767.0) * leftVolume;
                    output[n + 1] = (input[n + 1] / 32767.0) * rightVolume;
                }
            }
            break;
        }
        case 1: {
            if (optimized) {
                for (let n = 0, m = 0; n < input.length; n++) {
                    output[m++] = output[m++] = (input[n] / 32767.0);
                }
            } else {
                for (let n = 0, m = 0; n < input.length; n++) {
                    let sample = (input[n] / 32767.0);
                    output[m++] = sample * leftVolume;
                    output[m++] = sample * rightVolume;
                }
            }
            break;
        }
    }
    return output;
}
