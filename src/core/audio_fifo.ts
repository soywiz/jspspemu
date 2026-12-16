import type {PspAudio, PspAudioChannel} from './audio';

const capacity = 24;
const batchFrames = 128;
const room = 0x20;

export class AudioFifo {
    static readonly address = 0x1e000000;
    static readonly interrupt = 1 << 12;

    private readonly registers = new Int32Array(0x80 / 4);
    private readonly samples = new Int32Array(capacity);
    private readIndex = 0;
    private count = 0;
    private idleAt = Infinity;
    private nextSample = Infinity;
    private frequency = 44100;
    private channel?: PspAudioChannel;
    private readonly batch = new Int16Array(batchFrames * 2);
    private batchLength = 0;

    constructor(private readonly audio: PspAudio) { }

    private get enabled() { return !!(this.registers[0x10 / 4] & 2); }
    private get period() { return 1000000 / this.frequency; }

    setFrequency(frequency: number, now: number) {
        this.advance(now);
        this.output();
        this.frequency = frequency;
        if (this.channel) this.channel.frequency = frequency;
        if (this.count) this.nextSample = now + this.period;
    }

    read(offset: number, now: number) {
        this.advance(now);
        if (offset === 0x28) return (this.enabled ? 0x10 : 0) | (this.count < capacity ? room : 0) | (now >= this.idleAt ? 2 : 0);
        return this.registers[offset >>> 2];
    }

    write(offset: number, value: number, now: number) {
        this.advance(now);
        this.registers[offset >>> 2] = value;
        if (offset !== 0x70 || this.count === capacity) return;
        this.samples[(this.readIndex + this.count) % capacity] = value;
        this.count++;
        this.idleAt = Infinity;
        if (this.nextSample === Infinity && this.enabled) this.nextSample = now + this.period;
    }

    interrupt(now: number) {
        this.advance(now);
        return this.enabled && (this.registers[0x24 / 4] & 2) && this.count < capacity ? AudioFifo.interrupt : 0;
    }

    nextInterrupt(now: number) {
        return this.interrupt(now) ? now : this.enabled && (this.registers[0x24 / 4] & 2) ? this.nextSample : Infinity;
    }

    private advance(now: number) {
        if (!this.enabled) return;
        if (this.count && this.nextSample === Infinity) this.nextSample = now + this.period;
        while (this.count && now >= this.nextSample) {
            const sample = this.samples[this.readIndex];
            this.readIndex = (this.readIndex + 1) % capacity;
            this.count--;
            this.nextSample += this.period;
            this.batch[this.batchLength++] = sample;
            this.batch[this.batchLength++] = sample >> 16;
            if (this.batchLength === this.batch.length) this.output();
        }
        if (!this.count && this.nextSample < Infinity) {
            // The serializer is still playing the final sample after it leaves the FIFO.
            this.idleAt = this.nextSample;
            this.nextSample = Infinity;
            this.output();
        }
    }

    private output() {
        if (!this.batchLength) return;
        if (!this.channel) {
            this.channel = this.audio.createChannel(true);
            this.channel.frequency = this.frequency;
            this.channel.start();
        }
        void this.channel.playAsync(2, this.batch.slice(0, this.batchLength), 1, 1);
        this.batchLength = 0;
    }
}
