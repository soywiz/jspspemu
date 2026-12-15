import "../emu/global"

export class PspRtc {
	private clockOffset = 0;
	private unixOffset = 0;

	restoreClock(elapsedMs: number, unixTime: number) {
		this.clockOffset += elapsedMs;
		this.unixOffset = Date.now() - unixTime;
	}
	getCurrentUnixMilliseconds() { return Date.now() - this.unixOffset; }
	getCurrentUnixSeconds() { return this.getCurrentUnixMilliseconds() / 1000; }
	getCurrentUnixMicroseconds() { return this.getCurrentUnixMilliseconds() * 1000; }
	getClockMicroseconds() { return ((performance.now() - this.clockOffset) * 1000) >>> 0; }
	getDayOfWeek(year: number, month: number, day: number) { return new Date(year, month - 1, day).getDay(); }
	getDaysInMonth(year: number, month: number) { return new Date(year, month, 0).getDate(); }
}
