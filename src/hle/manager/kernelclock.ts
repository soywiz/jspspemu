import {Integer64} from "../../global/int64";
import {registerStateCallback} from "../../global/state_callback";

interface Timer {
    deadline: number;
    run: () => void;
}

const CYCLES_PER_MICROSECOND = 222;
const MAX_HOST_TIMEOUT = 0x7FFFFFFF;
const CYCLES_PER_MILLISECOND = CYCLES_PER_MICROSECOND * 1000;
const MAX_IDLE_OVERRUN_MS = 32;
const MAX_PLAYBACK_OVERRUN_MS = 64;
const MAX_IDLE_CATCH_UP_MS = 16;
const MAX_HOST_CLOCK_LEAD_MS = 0.75;
const FRAME_PACING_MS = 100;
const FRAME_LEAD_MS = 8;
const CPU_COUNT_MODULUS = 0x100000000;
const CPU_COMPARE_INTERVAL = CPU_COUNT_MODULUS / 2;

export class KernelClock {
    // Host-only wakeups do not belong in a saved PSP timer queue.
    private static readonly playbackTimers = new WeakMap<KernelClock, ReturnType<typeof setTimeout>>();
    private static readonly unthrottled = new WeakMap<KernelClock, () => boolean>();
    private static readonly pausedByPlayer = new WeakSet<KernelClock>();
    private static readonly cancelScheduled = registerStateCallback('clock.cancelScheduled', ({clock, timer}: {clock: KernelClock, timer: Timer}) => {
        const index = clock.timers.indexOf(timer);
        if (index < 0) return;
        // The idle timeout closes over the old head. Account for elapsed time
        // against its deadline before replacing it with the next wakeup.
        const rearm = index === 0 && clock.isIdle;
        if (rearm) clock.leaveIdle();
        clock.timers.splice(index, 1);
        if (index === 0) clock.nextDeadline = clock.timers[0]?.deadline ?? Infinity;
        if (rearm) clock.resumeIdle();
    });
    // Keep deadlines in units of the default clock so changing CPU speed preserves elapsed time.
    private cycles = 0;
    private cpuCycleScale = 1;
    private cpuCycleAnchor = 0;
    private cpuCyclesAtAnchor = 0;
    private cpuCountOffset = 0;
    private cpuCompare = CPU_COMPARE_INTERVAL;
    private cpuCompareDeadline = CPU_COMPARE_INTERVAL;
    private cpuCountHigh = 0;
    private cpuCountSample = 0;
    private timers: Timer[] = [];
    private nextDeadline = Infinity;
    private idleStart: number | undefined;
    private idleTimer: ReturnType<typeof setTimeout> | undefined;
    private hostClockOffset?: number;
    private playbackUntil = 0;
    private suspendedForPower = false;

    constructor(private wakeScheduler: () => void, private readonly followHostTime = false) { }

    get microseconds() { return this.cycles / CYCLES_PER_MICROSECOND; }
    get eventMicroseconds() { return this.eventMicrosecondsAfter(0); }

    eventMicrosecondsAfter(delayMicroseconds: number) {
        // Add the delay in guest cycles, like schedule(), before converting the deadline.
        const delayCycles = Math.ceil(delayMicroseconds * CYCLES_PER_MICROSECOND);
        return (this.cycles + this.elapsedIdleCycles() + delayCycles) / CYCLES_PER_MICROSECOND;
    }

    get isIdle() { return this.idleStart !== undefined; }
    private get timeUntilDeadline() { return this.nextDeadline - this.cycles; }
    get cyclesUntilDeadline() { return Math.ceil(this.timeUntilDeadline / this.cpuCycleScale); }
    get deadlineReached() { return this.cycles >= this.nextDeadline; }

    boundedCyclesUntilDeadline(limit: number) {
        const remaining = this.timeUntilDeadline, scale = this.cpuCycleScale;
        return remaining > limit * scale ? limit : Math.ceil(remaining / scale);
    }

    get fastForward() { return KernelClock.unthrottled.has(this); }

    setFastForward(enabled: boolean, waitingForHost: () => boolean = () => false) {
        if (this.fastForward === enabled) return;
        const waiting = this.isIdle || KernelClock.playbackTimers.has(this);
        this.leaveIdle();
        this.resetHostTiming();
        if (enabled) KernelClock.unthrottled.set(this, waitingForHost);
        else KernelClock.unthrottled.delete(this);
        if (waiting) this.wakeScheduler();
    }

    cyclesToMicroseconds(cycles: number) { return cycles * this.cpuCycleScale / CYCLES_PER_MICROSECOND; }

    setCpuFrequency(mhz: number) {
        const scale = CYCLES_PER_MICROSECOND / mhz;
        if (scale === this.cpuCycleScale) return;
        this.cpuCyclesAtAnchor = this.elapsedCpuCycles;
        this.cpuCycleAnchor = this.cycles;
        this.cpuCycleScale = scale;
    }

    private get elapsedCpuCycles() {
        return (this.cpuCyclesAtAnchor ?? 0) + (this.cycles - (this.cpuCycleAnchor ?? 0)) / this.cpuCycleScale;
    }

    private get cpuCountTicks() {
        const cycles = this.elapsedCpuCycles;
        // COUNT advances at half the CPU clock. Account for rounding in the normalized scheduler clock.
        return Math.floor(cycles / 2 + cycles * Number.EPSILON);
    }

    private countWord(ticks: number) { return (ticks + (this.cpuCountOffset ?? 0)) >>> 0; }

    readCpuCount() { return this.countWord(this.cpuCountTicks); }

    writeCpuCount(value: number) {
        const ticks = this.cpuCountTicks;
        this.sampleCpuCompare(ticks);
        this.cpuCountOffset = (value >>> 0) - ticks;
        this.scheduleCpuCompare(ticks, this.cpuCompare ?? CPU_COMPARE_INTERVAL);
    }

    readCpuCompare() {
        this.sampleCpuCompare(this.cpuCountTicks);
        return this.cpuCompare ?? CPU_COMPARE_INTERVAL;
    }

    writeCpuCompare(value: number) {
        const ticks = this.cpuCountTicks;
        this.sampleCpuCompare(ticks);
        this.scheduleCpuCompare(ticks, value >>> 0);
    }

    private scheduleCpuCompare(ticks: number, compare: number) {
        const distance = (compare - this.countWord(ticks)) >>> 0;
        this.cpuCompareDeadline = ticks + (distance || CPU_COUNT_MODULUS);
        this.cpuCompare = compare;
    }

    private sampleCpuCompare(ticks: number) {
        const deadline = this.cpuCompareDeadline ?? CPU_COMPARE_INTERVAL;
        if (ticks < deadline) return;
        // InterruptMan alternates the compare value by half a wrap and increments the high word on compare zero.
        const firstCompare = this.cpuCompare ?? CPU_COMPARE_INTERVAL;
        const matches = Math.floor((ticks - deadline) / CPU_COMPARE_INTERVAL) + 1;
        if (firstCompare === 0 || firstCompare === CPU_COMPARE_INTERVAL) {
            this.cpuCountHigh = ((this.cpuCountHigh ?? 0) + Math.floor((matches + Number(firstCompare === 0)) / 2)) >>> 0;
        }
        this.cpuCountSample = (firstCompare + ((matches - 1) & 1) * CPU_COMPARE_INTERVAL) >>> 0;
        this.cpuCompare = (this.cpuCountSample + CPU_COMPARE_INTERVAL) >>> 0;
        this.cpuCompareDeadline = deadline + matches * CPU_COMPARE_INTERVAL;
    }

    readCpuCountWide(updateSample = true) {
        const ticks = this.cpuCountTicks;
        this.sampleCpuCompare(ticks);
        const low = this.countWord(ticks);
        const wrapped = low < (this.cpuCountSample ?? 0);
        if (updateSample && !wrapped) this.cpuCountSample = low;
        return Integer64.fromBits(low, (this.cpuCountHigh ?? 0) + Number(wrapped));
    }

    readSampledCpuCount() {
        this.sampleCpuCompare(this.cpuCountTicks);
        return this.cpuCountSample ?? 0;
    }

    advance(cycles: number) {
        this.cycles += cycles * this.cpuCycleScale;
        return this.cycles >= this.nextDeadline;
    }

    advanceMicroseconds(microseconds: number) {
        if (this.suspendedForPower || KernelClock.pausedByPlayer.has(this)) return;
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
        this.nextDeadline = this.timers[0].deadline;
        if (wasIdle) this.resumeIdle();
        return KernelClock.cancelScheduled({clock: this, timer});
    }

    private resumeIdle() {
        if (this.timeUntilDeadline <= 0) this.wakeScheduler();
        else this.idle();
    }

    runDue() {
        if (this.timeUntilDeadline > 0 || this.suspendedForPower || KernelClock.pausedByPlayer.has(this)) return false;
        const timer = this.timers.shift()!;
        this.nextDeadline = this.timers[0]?.deadline ?? Infinity;
        timer.run();
        return true;
    }

    // Movie decoders and interrupt-driven flips can keep running even when
    // the scheduler never gets a full idle interval. Keep one host baseline
    // across consecutive frames and let it expire during long loading loops.
    paceFrame() {
        if (!this.followHostTime || this.fastForward) return;
        if (this.cycles >= this.playbackUntil) {
            this.hostClockOffset = performance.now() - this.cycles / CYCLES_PER_MILLISECOND;
        }
        this.playbackUntil = this.cycles + FRAME_PACING_MS * CYCLES_PER_MILLISECOND;
    }

    waitForPlayback(now: number) {
        if (this.cycles >= this.playbackUntil || this.hostClockOffset === undefined) return false;
        if (KernelClock.playbackTimers.has(this)) return true;
        const ahead = this.hostClockOffset + this.cycles / CYCLES_PER_MILLISECOND - now;
        // A heavy frame can run late and still recover during the next idle interval.
        if (ahead < -MAX_PLAYBACK_OVERRUN_MS) this.hostClockOffset -= ahead + MAX_PLAYBACK_OVERRUN_MS;
        if (ahead <= FRAME_LEAD_MS) return false;
        // Hold the CPU, without advancing to a timer deadline as idle() does.
        KernelClock.playbackTimers.set(this, setTimeout(() => {
            KernelClock.playbackTimers.delete(this);
            this.wakeScheduler();
        }, Math.ceil(ahead - MAX_HOST_CLOCK_LEAD_MS)));
        return true;
    }

    idle() {
        if (this.suspendedForPower || KernelClock.pausedByPlayer.has(this)) return;
        const timer = this.timers[0];
        // Skip the wall-clock sleep, preserving VBlank, audio and all earlier
        // device deadlines. The scheduler still dispatches one event at a time.
        const waitingForHost = KernelClock.unthrottled.get(this);
        if (timer && waitingForHost) {
            if (waitingForHost()) return;
            this.cycles = Math.max(this.cycles, timer.deadline);
            this.wakeScheduler();
            return;
        }
        const now = this.idleStart = performance.now();
        if (!timer) {
            this.resetHostTiming();
            return;
        }
        if (this.followHostTime) {
            const guestMs = this.cycles / CYCLES_PER_MILLISECOND;
            const observedOffset = this.idleStart - guestMs;
            const offset = this.hostClockOffset ?? observedOffset;
            const maxOverrun = this.cycles < this.playbackUntil ? MAX_PLAYBACK_OVERRUN_MS : MAX_IDLE_OVERRUN_MS;
            // A busy loading loop can run far ahead before the first idle.
            // Keep about one frame of host catch-up, plus the time until the next guest event.
            this.hostClockOffset = Math.min(observedOffset + MAX_IDLE_CATCH_UP_MS,
                Math.max(observedOffset - maxOverrun, offset));
            this.idleStart = this.hostClockOffset + guestMs;
        }
        const milliseconds = this.timeUntilDeadline / CYCLES_PER_MILLISECOND - (now - this.idleStart);
        if (this.followHostTime && milliseconds <= MAX_HOST_CLOCK_LEAD_MS) {
            // Avoid rounding a near guest deadline up to a whole host timer tick.
            this.cycles = Math.max(this.cycles, timer.deadline);
            this.idleStart = undefined;
            this.wakeScheduler();
            return;
        }
        if (milliseconds <= 0) return;
        if (milliseconds > MAX_HOST_TIMEOUT) {
            this.idleTimer = setTimeout(() => {
                this.leaveIdle();
                this.wakeScheduler();
            }, MAX_HOST_TIMEOUT);
            return;
        }
        const lead = this.followHostTime ? MAX_HOST_CLOCK_LEAD_MS : 0;
        this.idleTimer = setTimeout(() => {
            // Device work may have advanced past this deadline while the
            // host timeout was armed. Dispatch it without rewinding the PSP.
            this.cycles = Math.max(this.cycles, timer.deadline);
            this.idleStart = this.idleTimer = undefined;
            this.wakeScheduler();
        }, Math.ceil(milliseconds - lead));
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
        const elapsed = (performance.now() - this.idleStart) * CYCLES_PER_MILLISECOND;
        return Math.max(0, Math.min(Math.floor(elapsed), this.timeUntilDeadline));
    }

    resetHostTiming() {
        const playbackTimer = KernelClock.playbackTimers.get(this);
        if (playbackTimer !== undefined) {
            clearTimeout(playbackTimer);
            KernelClock.playbackTimers.delete(this);
        }
        this.hostClockOffset = undefined;
        this.playbackUntil = 0;
        // A state from an older build has the queued deadlines without a cached head.
        this.nextDeadline = this.timers[0]?.deadline ?? Infinity;
    }

    setPowerSuspended(suspended: boolean) {
        this.leaveIdle();
        this.resetHostTiming();
        this.suspendedForPower = suspended;
        if (!suspended) this.wakeScheduler();
    }

    setPlayerPaused(paused: boolean) {
        this.leaveIdle();
        this.resetHostTiming();
        if (paused) KernelClock.pausedByPlayer.add(this);
        else KernelClock.pausedByPlayer.delete(this);
    }

    stop() {
        this.leaveIdle();
        this.timers.length = 0;
        this.resetHostTiming();
    }
}
