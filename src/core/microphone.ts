import type {Stream} from '../global/stream';

export type MicrophoneInput =
    {token: number, connected: boolean} |
    {token: number, sampleRate: number, samples: Float32Array, connect?: true};

type MicrophoneClient = 'audio' | 'camera';
const analogRefillSeconds = 0.045;

// Keep live PCM outside the PSP state. Bound the queue if guest capture falls behind.
export class MicrophonePort {
    onRequest?: (token?: number) => void;
    onConnectionChanged?: () => void;
    private generation = 0;
    private token?: number;
    private readonly clients = new Set<MicrophoneClient>();
    private queue = new Float32Array(0);
    private sampleRate = 0;
    private head = 0;
    private length = 0;
    private phase = 0;
    private refillingAnalog = false;
    connected = false;

    offer(client: MicrophoneClient = 'audio') {
        this.clients.add(client);
        if (this.token !== undefined) return;
        this.token = ++this.generation;
        this.onRequest?.(this.token);
    }

    release(client: MicrophoneClient) {
        if (this.clients.delete(client) && !this.clients.size) this.close();
    }

    close() {
        this.clients.clear();
        if (this.token === undefined) return;
        this.token = undefined;
        const wasConnected = this.connected;
        this.clear();
        this.onRequest?.();
        if (wasConnected) this.onConnectionChanged?.();
    }

    private clear() {
        this.connected = false;
        this.head = this.length = this.phase = 0;
        this.refillingAnalog = false;
    }

    receive(input: MicrophoneInput) {
        if (input.token !== this.token) return;
        if ('connected' in input) {
            const changed = this.connected !== input.connected;
            if (input.connected) this.connected = true;
            else this.clear();
            if (changed) this.onConnectionChanged?.();
            return;
        }
        const {sampleRate, samples, connect} = input;
        if ((!this.connected && !connect) || !samples.length ||
            !Number.isInteger(sampleRate) || sampleRate < 8000 || sampleRate > 192000) return;
        if (sampleRate !== this.sampleRate) {
            this.sampleRate = sampleRate;
            // Some games request more than half a second in a single guest read.
            this.queue = new Float32Array(sampleRate);
            this.head = this.length = this.phase = 0;
            this.refillingAnalog = false;
        }
        const capacity = this.queue.length;
        const chunk = samples.subarray(Math.max(0, samples.length - capacity));
        const tail = (this.head + this.length) % capacity;
        const overflow = Math.max(0, this.length + chunk.length - capacity);
        if (overflow) this.phase = 0;
        this.head = (this.head + overflow) % capacity;
        this.length += chunk.length - overflow;
        const first = Math.min(chunk.length, capacity - tail);
        this.queue.set(chunk.subarray(0, first), tail);
        this.queue.set(chunk.subarray(first), 0);
        // A guest can begin recording as soon as the connection is announced.
        if (!this.connected) {
            this.connected = true;
            this.onConnectionChanged?.();
        }
    }

    beginCapture(idleMicroseconds: number) {
        const jitterMicroseconds = 25000;
        // A guest can queue the next DMA transfer as soon as the previous one completes.
        if (idleMicroseconds <= jitterMicroseconds) return;
        // Keep roughly one browser audio block for delivery jitter when the guest starts recording.
        // An idle microphone can otherwise leave nearly a second of older speech in the queue.
        const recentFrames = Math.ceil(this.sampleRate * jitterMicroseconds / 1000000);
        const discard = this.length - recentFrames;
        if (discard <= 0) return;
        this.head = (this.head + discard) % this.queue.length;
        this.length = recentFrames;
        this.phase = 0;
    }

    writePcm(output: Stream | null, count: number, frequency: number, adjustLevel?: (sample: number) => number,
             framesPerSample = 1, analog = false) {
        // Guest DMA still advances on time. After an underrun, retain about
        // two browser worklet blocks so the next delivery stays contiguous.
        const available = analog && this.refillingAnalog && this.length < Math.ceil(this.sampleRate * analogRefillSeconds)
            ? 0 : this.length;
        const step = this.sampleRate / (frequency * framesPerSample);
        const capacity = this.queue.length;
        let phase = this.phase;
        let sample = 0;
        for (; sample < count && phase < available; sample++) {
            let sum = 0;
            for (let frame = 0; frame < framesPerSample && phase < available; frame++, phase += step) {
                const index = Math.floor(phase);
                const a = this.queue[(this.head + index) % capacity];
                const b = this.queue[(this.head + Math.min(index + 1, available - 1)) % capacity];
                const interpolated = a + (b - a) * (phase - index);
                const adjusted = adjustLevel ? adjustLevel(interpolated) : interpolated;
                const value = Math.max(-1, Math.min(1, adjusted));
                sum += Math.round(value * (value < 0 ? 32768 : 32767));
            }
            output?.writeInt16(Math.floor(sum / framesPerSample));
        }
        const consumed = Math.min(available, Math.floor(phase));
        if (consumed) this.head = (this.head + consumed) % capacity;
        this.length -= consumed;
        this.phase = this.length ? phase - consumed : 0;
        if (analog) this.refillingAnalog = sample < count;
        if (output) for (; sample < count; sample++) output.writeInt16(0);
    }
}
