import {waitAsync} from "../global/async";
import {convertS16ToF32} from "../core/audio";
import {AudioTempo, StereoOverlap} from "./audioTempo";

const callbackFrames = 1024;
const primingCallbacks = 2;

export class PspAudioBuffer {
    offset: number = 0;

    constructor(private readedCallback: Function | null, public data: Float32Array) {
    }

    resolve() {
        if (this.readedCallback) this.readedCallback();
        this.readedCallback = null;
    }

    get hasMore() {
        return this.offset < this.length;
    }

    read() {
        return this.data[this.offset++]
    }

    get available() {
        return this.length - this.offset;
    }

    get length() {
        return this.data.length;
    }
}

export class Audio2Channel {
    private buffers: PspAudioBuffer[] = [];
    private queuedFrames = 0;
    private priming = 0;
    private waitForSecondPacket = 0;
    private silentFrames = Infinity;
    private readonly overlap = new StereoOverlap(callbackFrames);
    private realtime = false;
    private correction = 0;
    private node?: ScriptProcessorNode;
    private sourceRate = 0;
    private sourcePosition = 0;
    currentBuffer: PspAudioBuffer | undefined | null;

    constructor(public id: number, public context: AudioContext | null, private readonly tempo = new AudioTempo()) {
        if (this.context) {
            this.node = this.context.createScriptProcessor(callbackFrames, 2, 2)
            this.node.addEventListener("audioprocess", (e) => {
                this.process(e)
            })
        }
    }

    start() {
        if (this.node) this.node.connect(this.context!.destination);
    }

    stop() {
        if (this.node) this.node.disconnect();
        this.currentBuffer?.resolve();
        this.currentBuffer = null;
        for (const buffer of this.buffers) buffer.resolve();
        this.buffers.length = 0;
        this.queuedFrames = this.priming = this.waitForSecondPacket = this.sourcePosition = 0;
        this.silentFrames = Infinity;
        this.overlap.clear();
    }

    process(e: AudioProcessingEvent) {
        const left = e.outputBuffer.getChannelData(0);
        const right = e.outputBuffer.getChannelData(1);
        const sampleCount = left.length;
        const hidden = document.hidden;
        if (this.priming > 0) {
            this.priming--;
            return;
        }
        if (this.waitForSecondPacket > 0) {
            this.waitForSecondPacket--;
            return;
        }

        let n = this.overlap.begin(left, right);
        while (n < sampleCount) {
            if (!this.currentBuffer || this.currentBuffer.available < 2) {
                if (!this.buffers.length) {
                    this.silentFrames += sampleCount - n;
                    break;
                }

                for (let m = 0; m < Math.min(3, this.buffers.length); m++) {
                    this.buffers[m].resolve()
                }

                this.currentBuffer = this.buffers.shift()!;
                this.queuedFrames -= this.currentBuffer.length / 2;
            }
            const buffer = this.currentBuffer;
            const end = n + Math.min(sampleCount - n, buffer.available >> 1);
            while (n < end) {
                left[n] = buffer.read();
                right[n++] = buffer.read();
            }
        }
        if (n === sampleCount && this.realtime && this.tempo.speed < 1) {
            this.overlap.finish(left, right, Math.max(0.4, Math.min(1, this.tempo.speed + this.correction)));
        } else {
            this.overlap.clear();
        }
        if (hidden) {
            left.fill(0);
            right.fill(0);
        }
    }

    async playAsync(data: Float32Array, realtime = false): Promise<any> {
        if (!this.node) {
            await waitAsync(10)
            return 0
        }

        if (data.length < 2) return 0;
        const frames = data.length / 2;
        this.realtime = realtime;
        this.waitForSecondPacket = 0;
        if (realtime) {
            // Movies can reuse a channel after just one empty callback.
            // Keep the longer gap for small, intermittent sound effects.
            const longPacket = frames > primingCallbacks * callbackFrames;
            const restartGap = frames < callbackFrames ? this.context!.sampleRate / 4
                : longPacket ? callbackFrames : primingCallbacks * callbackFrames;
            if (this.silentFrames >= restartGap) {
                this.priming = primingCallbacks;
                // Long packets can span the whole reserve while the movie
                // decoder starts. Allow one extra reserve only until the
                // next packet arrives, so a lone sound still drains.
                if (longPacket) this.waitForSecondPacket = primingCallbacks;
            }
            // Limit queued time, not packet count. Eight 64-frame packets
            // would fill only half of one callback.
            const limit = this.context!.sampleRate / 8;
            while (this.buffers.length && this.queuedFrames - this.buffers[0].length / 2 >= limit) {
                const dropped = this.buffers.shift()!;
                this.queuedFrames -= dropped.length / 2;
                dropped.resolve();
            }
            // Correct drift over the next half second. Measure *before* each
            // arrival so a long packet does not look like excess latency.
            const ahead = this.queuedFrames + this.overlap.pending + (this.currentBuffer?.available ?? 0) / 2;
            this.correction = 2 * (ahead / this.context!.sampleRate - 0.04);
        }
        this.silentFrames = 0;
        this.queuedFrames += frames;
        if (!realtime && this.buffers.length >= 8) {
            return new Promise<number>(resolve => this.buffers.push(new PspAudioBuffer(resolve, data)));
        }
        this.buffers.push(new PspAudioBuffer(null, data));
        return 0;
    }

    playDataAsync(channels: number, data: Int16Array, leftVolume: number, rightVolume: number, sourceRate: number, realtime: boolean, guestMs?: number): Promise<any> {
        if (realtime && guestMs !== undefined) this.tempo.observe(guestMs);
        const samples = convertS16ToF32(channels, data, leftVolume, rightVolume);
        const outputRate = this.context?.sampleRate;
        if (!outputRate || samples.length === 0) return this.playAsync(samples, realtime);
        if (this.sourceRate !== sourceRate) {
            this.sourceRate = sourceRate;
            this.sourcePosition = 0;
        }
        if (sourceRate === outputRate) return this.playAsync(samples, realtime);

        const frames = samples.length / 2;
        const step = sourceRate / outputRate;
        const resampledFrames = Math.max(0, Math.ceil((frames - this.sourcePosition) / step));
        const output = new Float32Array(resampledFrames * 2);
        for (let frame = 0; frame < resampledFrames; frame++) {
            const position = this.sourcePosition + frame * step;
            const first = Math.min(Math.floor(position), frames - 1);
            const next = Math.min(first + 1, frames - 1);
            const fraction = position - first;
            output[frame * 2] = samples[first * 2] + fraction * (samples[next * 2] - samples[first * 2]);
            output[frame * 2 + 1] = samples[first * 2 + 1] + fraction * (samples[next * 2 + 1] - samples[first * 2 + 1]);
        }
        this.sourcePosition = Math.max(0, this.sourcePosition + resampledFrames * step - frames);
        return this.playAsync(output, realtime);
    }
}

export class Html5Audio2 {
    private channels = new Map<number, Audio2Channel>();
    private tempo = new AudioTempo();
    private context: AudioContext | null = null;
    private paused = false;

    constructor() {
        try {
            this.context = new AudioContext();
        } catch (e) {
            console.error("Error creating AudioContext", e)
        }

        const unlock = () => {
            // Remove the touch start listener.
            document.removeEventListener("keydown", unlock, true)
            document.removeEventListener("touchstart", unlock, true)
            document.removeEventListener("mousedown", unlock, true)

            const ctx = this.context

            if (ctx != null && !this.paused) {
                // If already created the audio context, we try to resume it
                ctx.resume()

                const source = ctx.createBufferSource()

                source.buffer = ctx.createBuffer(1, 1, 22050)
                source.connect(ctx.destination)
                source.start(0.0)
                if (ctx.resume) ctx.resume()
                source.onended = () => {
                    source.disconnect(0)
                    console.warn("Web Audio was successfully unlocked")
                }
            }
        }

        document.addEventListener("keydown", unlock, true)
        document.addEventListener("touchstart", unlock, true)
        document.addEventListener("mousedown", unlock, true)
    }

    setPaused(paused: boolean) {
        if (this.paused === paused) return;
        this.paused = paused;
        const operation = paused ? this.context?.suspend() : this.context?.resume();
        void operation?.catch(error => console.warn('Could not change game audio playback', error));
    }

    getChannel(id: number): Audio2Channel {
        if (!this.channels.has(id)) this.channels.set(id, new Audio2Channel(id, this.context, this.tempo));
        return this.channels.get(id)!;
    }

    startChannel(id: number) {
        return this.getChannel(id).start();
    }

    stopChannel(id: number) {
        const channel = this.channels.get(id);
        this.channels.delete(id);
        channel?.stop();
        if (!this.channels.size) this.tempo = new AudioTempo();
    }

    playDataAsync(id: number, channels: number, data: Int16Array, leftVolume: number, rightVolume: number, sourceRate = 44100, realtime = false, guestMs?: number) {
        return this.getChannel(id).playDataAsync(channels, data, leftVolume, rightVolume, sourceRate, realtime, guestMs);
    }
}
