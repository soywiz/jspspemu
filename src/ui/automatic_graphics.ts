const qualityLevels = [
    {scale: 4, fsr: true, fxaa: true},
    {scale: 4, fsr: false, fxaa: true},
    {scale: 2, fsr: false, fxaa: false},
    {scale: 1, fsr: false, fxaa: false},
] as const;

export const automaticGraphicsSampleMs = 500;

export interface DisplayActivity {
    vblanks: number;
    flips: number;
}

export class AutomaticGraphics {
    private level = 0;
    private previous?: DisplayActivity & {time: number; presented: number};
    private readonly recentDeficits: number[] = [];
    private settling = 1;

    get quality() { return qualityLevels[this.level]; }

    reset() {
        this.level = 0;
        this.settling = 1;
        this.suspend();
    }

    suspend() {
        this.previous = undefined;
        this.recentDeficits.length = 0;
    }

    sample(time: number, presented: number, activity: DisplayActivity, fsrActive: boolean) {
        const previous = this.previous;
        this.previous = {...activity, time, presented};
        if (!previous || this.level === qualityLevels.length - 1) return false;

        const seconds = (time - previous.time) / 1000;
        const vblanks = activity.vblanks - previous.vblanks;
        const flips = activity.flips - previous.flips;
        const frames = presented - previous.presented;
        if (seconds < 0.35 || seconds > 2.5 || vblanks <= 0 || flips < 0 || frames < 0 || (!flips && !frames)) {
            this.recentDeficits.length = 0;
            return false;
        }
        if (this.settling > 0) {
            this.settling--;
            return false;
        }

        // Full PSP speed is about 60 VBlanks/s, even for games that draw at 30 FPS.
        // For games that swap buffers, also check whether we present the requested frames.
        const deficit = Math.max(56 * seconds - vblanks, flips >= 8 * seconds ? flips * 0.88 - frames : 0);
        const previousDeficit = this.recentDeficits[this.recentDeficits.length - 1] ?? 0;
        this.recentDeficits.push(deficit);
        if (this.recentDeficits.length > 6) this.recentDeficits.shift();
        if (deficit <= 0) return false;

        // Two consecutive samples can trigger sooner when the deficit exceeds
        // what one 250 ms interruption produces at full guest speed.
        const severe = previousDeficit > 0 && previousDeficit + deficit >= 14;
        // Give shallow deficits time to recover before lowering the quality.
        const recentSlowSamples = this.recentDeficits.slice(-4).filter(sample => sample > 0);
        const sustained = recentSlowSamples.length >= 3 && recentSlowSamples.reduce((sum, sample) => sum + sample, 0) >= 6;
        const persistent = this.recentDeficits.length === 6 && this.recentDeficits.every(sample => sample > 0);
        if (!severe && !sustained && !persistent) return false;

        // On smaller displays FSR is already inactive. Lower the render scale
        // immediately instead of waiting through another full sampling period.
        this.level += this.quality.fsr && !fsrActive ? 2 : 1;
        this.recentDeficits.length = 0;
        this.settling = 2;
        return true;
    }
}
