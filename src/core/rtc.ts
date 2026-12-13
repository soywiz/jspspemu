import "../emu/global"

export class PspRtc {
	getCurrentUnixSeconds() { return Date.now() / 1000; }
	getCurrentUnixMicroseconds() { return Date.now() * 1000; }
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
