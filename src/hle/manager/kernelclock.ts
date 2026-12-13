interface Timer {
    deadline: number;
    run: () => void;
}

const CYCLES_PER_MICROSECOND = 222;

export class KernelClock {
    private cycles = 0;
    private timers: Timer[] = [];
    private idleStart: number | undefined;
    private idleTimer: ReturnType<typeof setTimeout> | undefined;

    constructor(private wakeScheduler: () => void) { }

    get microseconds() { return this.cycles / CYCLES_PER_MICROSECOND; }
    get cyclesUntilDeadline() { return (this.timers[0]?.deadline ?? Infinity) - this.cycles; }

    advance(cycles: number) {
        this.cycles += cycles;
        return this.cyclesUntilDeadline <= 0;
    }

    schedule(microseconds: number, run: () => void) {
        const timer = {deadline: this.cycles + Math.ceil(microseconds * CYCLES_PER_MICROSECOND), run};
        const index = this.timers.findIndex(other => other.deadline > timer.deadline);
        this.timers.splice(index < 0 ? this.timers.length : index, 0, timer);
        return () => {
            const index = this.timers.indexOf(timer);
            if (index >= 0) this.timers.splice(index, 1);
        };
    }

    runDue() {
        if (this.cyclesUntilDeadline > 0) return false;
        this.timers.shift()!.run();
        return true;
    }

    idle() {
        this.idleStart = performance.now();
        const timer = this.timers[0];
        if (!timer) return;
        const milliseconds = (timer.deadline - this.cycles) / (CYCLES_PER_MICROSECOND * 1000);
        if (milliseconds <= 0) return;
        this.idleTimer = setTimeout(() => {
            this.cycles = timer.deadline;
            this.idleStart = this.idleTimer = undefined;
            this.wakeScheduler();
        }, Math.ceil(milliseconds));
    }

    leaveIdle() {
        if (this.idleStart === undefined) return;
        // A host event can wake the CPU early. A late host timer cannot skip a guest deadline.
        const elapsed = (performance.now() - this.idleStart) * CYCLES_PER_MICROSECOND * 1000;
        this.cycles += Math.max(0, Math.min(Math.floor(elapsed), this.cyclesUntilDeadline));
        if (this.idleTimer !== undefined) clearTimeout(this.idleTimer);
        this.idleStart = this.idleTimer = undefined;
    }

    stop() {
        this.leaveIdle();
        this.timers.length = 0;
    }
}
