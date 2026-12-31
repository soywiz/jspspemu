const qualityLevels = [
    {scale: 4, fsr: true},
    {scale: 4, fsr: false},
    {scale: 2, fsr: false},
    {scale: 1, fsr: false},
] as const;

export interface DisplayActivity {
    vblanks: number;
    flips: number;
}

export class AutomaticGraphics {
    private level = 0;
    private previous?: DisplayActivity & {time: number; presented: number};
    private slowSamples = 0;
    private settling = 2;

    get quality() { return qualityLevels[this.level]; }

    reset() {
        this.level = 0;
        this.settling = 2;
        this.suspend();
    }

    suspend() {
        this.previous = undefined;
        this.slowSamples = 0;
    }

    sample(time: number, presented: number, activity: DisplayActivity) {
        const previous = this.previous;
        this.previous = {...activity, time, presented};
        if (!previous || this.level === qualityLevels.length - 1) return false;

        const seconds = (time - previous.time) / 1000;
        const vblanks = activity.vblanks - previous.vblanks;
        const flips = activity.flips - previous.flips;
        const frames = presented - previous.presented;
        if (seconds < 0.5 || seconds > 2.5 || vblanks <= 0 || flips < 0 || frames < 0 || (!flips && !frames)) {
            this.slowSamples = 0;
            return false;
        }
        if (this.settling > 0) {
            this.settling--;
            return false;
        }

        // Full PSP speed is about 60 VBlanks/s, even for games that draw at 30 FPS.
        // For games that swap buffers, also check whether we present the requested frames.
        const slow = vblanks < 56 * seconds || (flips >= 8 * seconds && frames < flips * 0.88);
        this.slowSamples = slow ? this.slowSamples + 1 : 0;
        if (this.slowSamples < 3) return false;

        this.level++;
        this.slowSamples = 0;
        this.settling = 2;
        return true;
    }
}
