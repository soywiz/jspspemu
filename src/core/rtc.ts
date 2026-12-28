import "../emu/global"
import type {EmulatedClock} from "./component";

interface KernelRtcFunctions {
    clock: number;
    time: number;
    gettimeofday: number;
    tick: number;
    gp: number;
}

export class PspRtc {
    private unixOrigin: number;
    kernelFunctions?: KernelRtcFunctions;

    constructor(private clock?: EmulatedClock) {
        this.unixOrigin = Date.now() * 1000 - Math.floor(clock?.microseconds ?? 0);
    }

    restoreClock(clock: EmulatedClock) {
        if (this.clock) return;
        // Old browser states read the wall clock on every query. Preserve
        // their current date once, then advance with the restored PSP clock.
        this.unixOrigin = this.getCurrentUnixMicroseconds() - Math.floor(clock.microseconds);
        this.clock = clock;
    }

    advanceDuringSuspend(microseconds: number) { this.unixOrigin += microseconds; }

	getCurrentUnixSeconds() { return this.getCurrentUnixMicroseconds() / 1000000; }
	getCurrentUnixMicroseconds() {
		return this.clock ? this.unixOrigin + Math.floor(this.clock.microseconds) : Date.now() * 1000;
	}
	getClockMicroseconds() { return (performance.now() * 1000) >>> 0; }
	isLeapYear(year: number) { return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0); }
	getDayOfWeek(year: number, month: number, day: number) {
		year >>>= 0;
		month >>>= 0;
		day >>>= 0;
		if (month === 0) month = 8;
		if (month > 12) {
			const extraMonths = month - 12;
			day = (day + Math.floor(extraMonths / 5) * 153 + [0, 31, 62, 92, 123][extraMonths % 5]) >>> 0;
			month = 12;
		}
		const date = new Date(0);
		date.setUTCFullYear(year % 400, month - 1, day % 7);
		return date.getUTCDay();
	}
	getDaysInMonth(year: number, month: number) {
		const date = new Date(0);
		date.setUTCFullYear(year % 400, month, 0);
		return date.getUTCDate();
	}
}
