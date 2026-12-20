// All PSP channels share the same clock, including when a movie switches
// from short PCM packets to long pieces of streamed music.
export class AudioTempo {
    private guest?: number;
    private host = 0;
    speed = 1;

    observe(guestMs: number) {
        const now = performance.now();
        const elapsed = now - this.host;
        if (this.guest === undefined || guestMs < this.guest || elapsed > 500) {
            this.speed = 1;
        } else {
            if (elapsed < 100) return;
            const progress = guestMs - this.guest;
            const ratio = progress / elapsed;
            // A worker can deliver one video frame's worth of packets in a
            // burst. Keep the same clock origin while a small deficit can
            // still be covered by the initial audio reserve. A sustained
            // slowdown accumulates lag even across short sample windows.
            if (ratio >= 0.94) {
                this.speed = 1;
            } else {
                if (this.speed === 1 && elapsed - progress < 1000 / 30 && elapsed < 300) return;
                this.speed = Math.max(0.4, ratio);
            }
        }
        this.guest = guestMs;
        this.host = now;
    }
}

// Waveform-similarity overlap-add. Repeat a slice of the current block
// without changing the sample rate. Both channels use the same splice.
export class StereoOverlap {
    private readonly left: Float32Array;
    private readonly right: Float32Array;
    private error = 0;
    pending = 0;

    constructor(frames: number) {
        this.left = new Float32Array(frames);
        this.right = new Float32Array(frames);
    }

    clear() {
        this.pending = this.error = 0;
    }

    begin(left: Float32Array, right: Float32Array) {
        const frames = this.pending;
        if (frames) {
            left.set(this.left.subarray(0, frames));
            right.set(this.right.subarray(0, frames));
            this.pending = 0;
        }
        return frames;
    }

    finish(left: Float32Array, right: Float32Array, speed: number) {
        const frames = left.length;
        const overlap = frames >> 2;
        const end = frames - overlap;
        const wanted = frames * (1 - speed) + this.error;
        const target = Math.round(wanted);
        const radius = frames >> 3;
        let lag = 0, best = Infinity;
        // Compare decimated windows around the target. Prefer the nearest
        // length for silence or multiple equally good periods.
        for (let d = Math.max(0, target - radius); d <= Math.min(end, target + radius); d++) {
            let score = 0;
            for (let i = end; i < frames; i += 4) {
                const l = left[i] - left[i - d], r = right[i] - right[i - d];
                score += l * l + r * r;
                if (score > best) break;
            }
            if (score < best || (score === best && Math.abs(d - target) < Math.abs(lag - target))) {
                best = score;
                lag = d;
            }
        }
        this.error = Math.max(-radius, Math.min(radius, wanted - lag));
        if (!lag) return;
        this.pending = lag;
        this.left.set(left.subarray(frames - lag));
        this.right.set(right.subarray(frames - lag));
        // Work backwards: the two windows can overlap.
        for (let i = frames - 1; i >= end; i--) {
            const mix = (i - end) / overlap;
            left[i] += (left[i - lag] - left[i]) * mix;
            right[i] += (right[i - lag] - right[i]) * mix;
        }
    }
}
