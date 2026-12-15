interface Timer {
    deadline: number;
    run: () => void;
}

const CYCLES_PER_MICROSECOND = 222;
const MAX_HOST_TIMEOUT = 0x7FFFFFFF;

export class KernelClock {
    // Keep deadlines in units of the default clock so changing CPU speed preserves elapsed time.
    private cycles = 0;
    private cpuCycleScale = 1;
    private timers: Timer[] = [];
    private idleStart: number | undefined;
    private idleTimer: ReturnType<typeof setTimeout> | undefined;

    constructor(private wakeScheduler: () => void) { }

    get microseconds() { return this.cycles / CYCLES_PER_MICROSECOND; }
    get eventMicroseconds() { return (this.cycles + this.elapsedIdleCycles()) / CYCLES_PER_MICROSECOND; }
    get isIdle() { return this.idleStart !== undefined; }
    private get timeUntilDeadline() { return (this.timers[0]?.deadline ?? Infinity) - this.cycles; }
    get cyclesUntilDeadline() { return Math.ceil(this.timeUntilDeadline / this.cpuCycleScale); }

    cyclesToMicroseconds(cycles: number) { return cycles * this.cpuCycleScale / CYCLES_PER_MICROSECOND; }

    setCpuFrequency(mhz: number) {
        this.cpuCycleScale = CYCLES_PER_MICROSECOND / mhz;
    }

    advance(cycles: number) {
        this.cycles += cycles * this.cpuCycleScale;
        return this.timeUntilDeadline <= 0;
    }

    advanceMicroseconds(microseconds: number) {
        this.cycles += microseconds * CYCLES_PER_MICROSECOND;
    }

    advanceBusyWork(microseconds: number) {
        const remaining = microseconds * CYCLES_PER_MICROSECOND;
        const elapsed = Math.min(remaining, Math.max(0, this.timeUntilDeadline));
        this.cycles += elapsed;
        return (remaining - elapsed) / CYCLES_PER_MICROSECOND;
    }

    schedule(microseconds: number, run: () => void) {
        // Host completions can schedule guest work after the scheduler has gone idle.
        const wasIdle = this.idleStart !== undefined;
        if (wasIdle) this.leaveIdle();
        const timer = {deadline: this.cycles + Math.ceil(microseconds * CYCLES_PER_MICROSECOND), run};
        const index = this.timers.findIndex(other => other.deadline > timer.deadline);
        this.timers.splice(index < 0 ? this.timers.length : index, 0, timer);
        if (wasIdle) {
            if (this.timeUntilDeadline <= 0) this.wakeScheduler();
            else this.idle();
        }
        return () => {
            const index = this.timers.indexOf(timer);
            if (index >= 0) this.timers.splice(index, 1);
        };
    }

    runDue() {
        if (this.timeUntilDeadline > 0) return false;
        this.timers.shift()!.run();
        return true;
    }

    idle() {
        this.idleStart = performance.now();
        const timer = this.timers[0];
        if (!timer) return;
        const milliseconds = (timer.deadline - this.cycles) / (CYCLES_PER_MICROSECOND * 1000);
        if (milliseconds <= 0) return;
        if (milliseconds > MAX_HOST_TIMEOUT) {
            this.idleTimer = setTimeout(() => {
                this.leaveIdle();
                this.wakeScheduler();
            }, MAX_HOST_TIMEOUT);
            return;
        }
        this.idleTimer = setTimeout(() => {
            this.cycles = timer.deadline;
            this.idleStart = this.idleTimer = undefined;
            this.wakeScheduler();
        }, Math.ceil(milliseconds));
    }

    leaveIdle() {
        if (this.idleStart === undefined) return;
        // A host event can wake the CPU early. A late host timer cannot skip a guest deadline.
        this.cycles += this.elapsedIdleCycles();
        if (this.idleTimer !== undefined) clearTimeout(this.idleTimer);
        this.idleStart = this.idleTimer = undefined;
    }

    private elapsedIdleCycles() {
        if (this.idleStart === undefined) return 0;
        const elapsed = (performance.now() - this.idleStart) * CYCLES_PER_MICROSECOND * 1000;
        return Math.max(0, Math.min(Math.floor(elapsed), this.timeUntilDeadline));
    }

    stop() {
        this.leaveIdle();
        this.timers.length = 0;
    }
}
