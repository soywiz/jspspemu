import { SceKernelErrors } from '../SceKernelErrors';
import {Stream} from "../../global/stream";
import {Integer64} from "../../global/int64";
import {EmulatorContext} from "../../emu/context";
import {Memory} from "../../core/memory";
import {I32, I64, nativeFunction, PTR, STRING, U32} from "../utils";
import {ScePspDateTime} from "../structs";
import {sprintf} from "../../global/utils";
import {registerStateCallback} from "../../global/state_callback";

const UNIX_EPOCH = Integer64.fromNumber(62135596800000000);
const FILETIME_EPOCH = Integer64.fromNumber(50491123200000000);
const TICKS_PER_SECOND = Integer64.fromInt(1000000);
const TICKS_PER_MINUTE = Integer64.fromInt(60000000);
const FILETIME_UNITS_PER_TICK = Integer64.fromInt(10);
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKDAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function divideUnsigned(value: Integer64, divisor: number) {
    const high = value.high >>> 0;
    const low = (high % divisor) * 0x100000000 + value.lowUnsigned;
    return Integer64.fromBits(Math.floor(low / divisor), Math.floor(high / divisor));
}

export class sceRtc {
    private static readonly updateAlarm = registerStateCallback('rtc.updateAlarm', (rtc: sceRtc) => rtc.refreshAlarmObserver(true));
    private alarmTick?: Integer64;
    private alarmObserver?: (value: number) => void;
    private alarmCallbackId?: number;
    private cancelAlarmUpdate?: () => void;
    private alarmReported = false;
    constructor(private context: EmulatorContext) { }

    setAlarmObserver(observer?: (value: number) => void) {
        this.alarmObserver = observer;
        this.refreshAlarmObserver(false);
    }

    private refreshAlarmObserver(notify: boolean) {
        this.cancelAlarmUpdate?.();
        this.cancelAlarmUpdate = undefined;
        if (!this.alarmObserver && !this.alarmCallbackId) return;
        const alarmed = this.sceRtcIsAlarmed() === 1;
        const changed = alarmed !== (this.alarmReported ?? false);
        this.alarmReported = alarmed;
        if (notify && changed) {
            this.alarmObserver?.(Number(alarmed));
            if (this.alarmCallbackId) this.context.callbackManager.notify(this.alarmCallbackId, Number(alarmed));
        }
        const remaining = this.alarmMicrosecondsRemaining();
        if (remaining === undefined) return;
        // Bound each scheduled interval so very distant unsigned ticks retain clock precision.
        const interval = Math.min(remaining, 86400000000);
        this.cancelAlarmUpdate = this.context.threadManager.clock.schedule(interval, sceRtc.updateAlarm(this));
    }

    alarmMicrosecondsRemaining() {
        if (!this.alarmTick || this.sceRtcIsAlarmed()) return;
        const remaining = this.alarmTick.sub(this.currentTick());
        return (remaining.high >>> 0) * 0x100000000 + remaining.lowUnsigned;
    }

    updateAlarmAfterWake() { this.refreshAlarmObserver(true); }

    private tickPointer(address: number) {
        const memory = this.context.memory;
        if (!address || (address & 3) || !memory.isValidAddress(address + 7)) return null;
        const pointer = memory.getPointerStream(address, 8);
        return pointer === Stream.INVALID ? null : pointer;
    }

    private validPointer(pointer: Stream | null, length: number): pointer is Stream {
        return !!pointer && pointer !== Stream.INVALID && pointer.length >= length;
    }

    private readDate(pointer: Stream | null) {
        if (this.validPointer(pointer, ScePspDateTime.struct.length)) return ScePspDateTime.struct.read(pointer);
    }

    private writeDate(pointer: Stream | null, date: ScePspDateTime) {
        if (!this.validPointer(pointer, ScePspDateTime.struct.length)) return false;
        ScePspDateTime.struct.write(pointer, date);
        return true;
    }

    @nativeFunction(0x9ED0AE87, 150)
    @nativeFunction(0x281144FE, 660)
    @I32 sceRtcCompareTick(@U32 leftAddress: number, @U32 rightAddress: number) {
        const leftPointer = this.tickPointer(leftAddress);
        const rightPointer = this.tickPointer(rightAddress);
        if (!leftPointer || !rightPointer) return 0;
        const left = leftPointer.readInt64(), right = rightPointer.readInt64();
        return Math.sign((left.high >>> 0) - (right.high >>> 0) || left.lowUnsigned - right.lowUnsigned);
    }

    private addTicks(destination: number, source: number, amount: Integer64, scale = 1) {
        const destinationPointer = this.tickPointer(destination);
        const sourcePointer = this.tickPointer(source);
        if (destinationPointer && sourcePointer) {
            const ticks = sourcePointer.readInt64();
            destinationPointer.writeUInt64(ticks.add(amount.multiply(Integer64.fromNumber(scale))));
        }
        return 0;
    }

    @nativeFunction(0x44F45E05, 150)
    @nativeFunction(0x26D25A5D, 150)
    @nativeFunction(0xB84AC7D7, 660)
    @I32 sceRtcTickAddTicks(@U32 destination: number, @U32 source: number, @I64 amount: Integer64) {
        return this.addTicks(destination, source, amount);
    }

    @nativeFunction(0xF2A4AFE5, 150)
    @nativeFunction(0x89FA4262, 660)
    @I32 sceRtcTickAddSeconds(@U32 destination: number, @U32 source: number, @I64 amount: Integer64) {
        return this.addTicks(destination, source, amount, 1000000);
    }

    @nativeFunction(0xE6605BCA, 150)
    @nativeFunction(0x77138347, 660)
    @I32 sceRtcTickAddMinutes(@U32 destination: number, @U32 source: number, @I64 amount: Integer64) {
        return this.addTicks(destination, source, amount, 60000000);
    }

    @nativeFunction(0x26D7A24A, 150)
    @nativeFunction(0x8413CADC, 660)
    @I32 sceRtcTickAddHours(@U32 destination: number, @U32 source: number, @I32 amount: number) {
        return this.addTicks(destination, source, Integer64.fromInt(amount), 3600000000);
    }

    @nativeFunction(0xE51B4B7A, 150)
    @nativeFunction(0xCB0538FD, 660)
    @I32 sceRtcTickAddDays(@U32 destination: number, @U32 source: number, @I32 amount: number) {
        return this.addTicks(destination, source, Integer64.fromInt(amount), 86400000000);
    }

    @nativeFunction(0xCF3A2CA8, 150)
    @nativeFunction(0x80F21937, 660)
    @I32 sceRtcTickAddWeeks(@U32 destination: number, @U32 source: number, @I32 amount: number) {
        return this.addTicks(destination, source, Integer64.fromInt(amount), 604800000000);
    }

    private addMonths(destination: number, source: number, months: number) {
        const destinationPointer = this.tickPointer(destination);
        const sourcePointer = this.tickPointer(source);
        if (!destinationPointer || !sourcePointer) return -1;

        const date = ScePspDateTime.fromTicks(sourcePointer.readInt64());
        const monthIndex = date.month - 1 + months;
        const years = Math.floor(monthIndex / 12);
        const year = date.year + years;
        if (year < 1 || year > 9999) return 0;

        date.year = year;
        date.month = monthIndex - years * 12 + 1;
        if (date.month === 2 && date.day === 29 && !this.context.rtc.isLeapYear(year)) date.day = 28;
        destinationPointer.writeUInt64(date.getTotalMicroseconds());
        return 0;
    }

    @nativeFunction(0xDBF74F1B, 150)
    @nativeFunction(0xE45726F6, 660)
    @I32 sceRtcTickAddMonths(@U32 destination: number, @U32 source: number, @I32 amount: number) {
        return this.addMonths(destination, source, amount);
    }

    @nativeFunction(0x42842C77, 150)
    @nativeFunction(0xAAAE90FF, 660)
    @I32 sceRtcTickAddYears(@U32 destination: number, @U32 source: number, @I32 amount: number) {
        return this.addMonths(destination, source, amount * 12);
    }

    private currentTick() {
        return UNIX_EPOCH.add(Integer64.fromNumber(this.context.rtc.getCurrentUnixMicroseconds()));
    }

    private get localOffset() {
        const {timezoneMinutes, daylightSavingTime} = this.context.config;
        return timezoneMinutes + (daylightSavingTime ? 60 : 0);
    }

    private convertZone(source: number, destination: number, offset: number) {
        const memory = this.context.memory;
        // The conversion imports accept unaligned ticks, including in-place conversion.
        if (!memory.isValidAddress(source) || memory.availableAfterAddress(source) < 8 ||
            !memory.isValidAddress(destination) || memory.availableAfterAddress(destination) < 8) return 1;
        const tick = memory.getPointerStream(source, 8)!.readInt64();
        memory.getPointerStream(destination, 8)!.writeUInt64(tick.add(Integer64.fromInt(offset).multiply(TICKS_PER_MINUTE)));
        return 0;
    }

    @nativeFunction(0x34885E0D, 150)
    @nativeFunction(0x2F20DAF0, 600)
    @nativeFunction(0xFF530D9F, 630)
    @nativeFunction(0x4E267E02, 660)
    @I32 sceRtcConvertUtcToLocalTime(@U32 source: number, @U32 destination: number) {
        return this.convertZone(source, destination, this.localOffset);
    }

    @nativeFunction(0x779242A2, 150)
    @nativeFunction(0x3E66CB7E, 660)
    @I32 sceRtcConvertLocalTimeToUTC(@U32 source: number, @U32 destination: number) {
        return this.convertZone(source, destination, -this.localOffset);
    }

    // No battery-backed clock history. Use the same stable past ticks as PPSSPP.
    @nativeFunction(0x203CEB0D, 200)
    @nativeFunction(0x7C6E9610, 660)
    @I32 sceRtcGetLastReincarnatedTime(@U32 output: number) {
        this.tickPointer(output)?.writeUInt64(UNIX_EPOCH.add(Integer64.fromNumber(40 * 365 * 86400 * 1000000)));
        return 0;
    }

    @nativeFunction(0x62685E98, 200)
    @nativeFunction(0xE98FEC46, 660)
    @I32 sceRtcGetLastAdjustedTime(@U32 output: number) {
        this.tickPointer(output)?.writeUInt64(UNIX_EPOCH.add(Integer64.fromNumber(41 * 365 * 86400 * 1000000)));
        return 0;
    }

    // Keep the alarm and any guest callback deadlines on the emulated RTC clock.
    @nativeFunction(0x7D1FBED3, 150)
    @nativeFunction(0x329E8E3A, 371)
    @nativeFunction(0x827BCB3F, 372)
    @nativeFunction(0x55AC1C23, 395)
    @nativeFunction(0xADAF231F, 503)
    @nativeFunction(0x68AED59A, 600)
    @nativeFunction(0x54B9C589, 631)
    @nativeFunction(0xE09880CF, 660)
    @I32 sceRtcSetAlarmTick(@U32 input: number) {
        const tick = this.tickPointer(input)?.readInt64();
        if (input && !tick) return -1;
        this.alarmTick = tick?.isZero() ? undefined : tick;
        this.refreshAlarmObserver(true);
        return 0;
    }

    @nativeFunction(0xC2DDBEB5, 150)
    @nativeFunction(0x366669D6, 660)
    @I32 sceRtcGetAlarmTick(@U32 output: number) {
        this.tickPointer(output)?.writeUInt64(this.alarmTick ?? Integer64.ZERO);
        return 0;
    }

    @nativeFunction(0x81FCDA34, 150)
    @nativeFunction(0xCF76CFE5, 660)
    @I32 sceRtcIsAlarmed() {
        const tick = this.alarmTick;
        if (!tick) return 0;
        const now = this.currentTick();
        return Number(now.high === tick.high ? now.lowUnsigned >= tick.lowUnsigned : (now.high >>> 0) > (tick.high >>> 0));
    }

    @nativeFunction(0xFB3B18CD, 271)
    @nativeFunction(0x530A903E, 660)
    @I32 sceRtcRegisterCallback(@I32 callback: number) {
        const manager = this.context.callbackManager;
        if (!manager.get(callback)) return SceKernelErrors.ERROR_INVALID_ID;
        if (this.alarmCallbackId && manager.get(this.alarmCallbackId)) return SceKernelErrors.ERROR_ALREADY;
        this.alarmCallbackId = callback;
        this.refreshAlarmObserver(false);
        return 0;
    }

    @nativeFunction(0x6A676D2D, 271)
    @nativeFunction(0x7D8E37E1, 660)
    @I32 sceRtcUnregisterCallback(@I32 callback: number) {
        if (this.alarmCallbackId !== callback) return SceKernelErrors.ERROR_NOT_FOUND;
        this.alarmCallbackId = undefined;
        this.refreshAlarmObserver(false);
        return 0;
    }

	@nativeFunction(0x3F7AD767, 150)
	@I32 sceRtcGetCurrentTick(@U32 address: number) {
        const memory = this.context.memory;
        if (memory.coherentRam && !(address & 3) && address >= Memory.MAIN_OFFSET &&
            address + 8 <= Memory.MAIN_OFFSET + memory.mainRamSize) {
            // Tight polling loops can request hundreds of thousands of ticks per second.
            // Add the epoch in two words so consecutive microseconds stay distinct.
            const us = this.context.rtc.getCurrentUnixMicroseconds();
            const low = (us >>> 0) + UNIX_EPOCH.lowUnsigned;
            memory.sw(address, low);
            memory.sw(address + 4, UNIX_EPOCH.high + Math.floor(us / 0x100000000) + (low >= 0x100000000 ? 1 : 0));
        } else {
            this.tickPointer(address)?.writeUInt64(this.currentTick());
        }
		this.context.threadManager.clock.advance(300);
        return 0;
    }

    @nativeFunction(0x011F03C1, 150)
    @nativeFunction(0x029CA3B3, 150)
    @I64 sceRtcGetAccumulativeTime() {
        this.context.threadManager.clock.advance(300);
        return this.currentTick();
    }

	@nativeFunction(0x57726BC1, 150)
    @nativeFunction(0x321A839A, 660)
    @I32 sceRtcGetDayOfWeek(@I32 year: number, @I32 month: number, @I32 day: number) {
		return this.context.rtc.getDayOfWeek(year, month, day);
	}

	@nativeFunction(0x05EF322C, 150)
    @nativeFunction(0x1DAB3CF3, 660)
    @I32 sceRtcGetDaysInMonth(@I32 year: number, @I32 month: number) {
		return this.context.rtc.getDaysInMonth(year, month);
	}

	@nativeFunction(0x42307A17, 150)
    @nativeFunction(0x00F66D06, 660)
	@I32 sceRtcIsLeapYear(@I32 year: number) {
		return Number(this.context.rtc.isLeapYear(year));
	}

	@nativeFunction(0x4B1B5E82, 150)
	@I32 sceRtcCheckValid(@PTR datePtr: Stream | null) {
		if (!datePtr || datePtr === Stream.INVALID || datePtr.length < ScePspDateTime.struct.length) return -1;
		const date = ScePspDateTime.struct.read(datePtr);
		if (date.year < 1 || date.year > 9999) return -1;
		if (date.month < 1 || date.month > 12) return -2;
		if (date.day < 1 || date.day > this.context.rtc.getDaysInMonth(date.year, date.month)) return -3;
		if (date.hour < 0 || date.hour > 23) return -4;
		if (date.minute < 0 || date.minute > 59) return -5;
		if (date.second < 0 || date.second > 59) return -6;
		if (date.microseconds < 0 || date.microseconds > 999999) return -7;
		return 0;
	}

	@nativeFunction(0xC41C2853, 150)
    @U32 sceRtcGetTickResolution(@PTR tickPtr: Stream) {
		return 1000000;
	}
	
	@nativeFunction(0x7ED29E40, 150)
    @nativeFunction(0x43F38ED8, 600)
    @nativeFunction(0x99037763, 630)
    @nativeFunction(0xE7B3ABF4, 660)
    @I32 sceRtcSetTick(@PTR datePtr: Stream, @PTR ticksPtr: Stream) {
        const ticks = ticksPtr.readInt64();
        datePtr.writeStruct(ScePspDateTime.struct, ScePspDateTime.fromTicks(ticks));
		return 0;
	}

	@nativeFunction(0x6FF40ACC, 150)
    @I32 sceRtcGetTick(@PTR datePtr: Stream, @PTR ticksPtr: Stream) {
        const date = this.readDate(datePtr);
        if (!date || date.year < 1 || date.year > 9999 || !this.validPointer(ticksPtr, 8)) {
            return SceKernelErrors.ERROR_INVALID_VALUE;
        }
        ticksPtr.writeUInt64(date.getTotalMicroseconds());
        return 0;
	}

    @nativeFunction(0x3A807CC8, 150)
    @nativeFunction(0x40B07E72, 660)
    @I32 sceRtcSetTime_t(@PTR date: Stream, @U32 seconds: number) {
        return this.sceRtcSetTime64_t(date, Integer64.fromUnsignedInt(seconds));
    }

    @nativeFunction(0x1909C99B, 200)
    @nativeFunction(0xCF4E0EE0, 660)
    @I32 sceRtcSetTime64_t(@PTR date: Stream, @I64 seconds: Integer64) {
        const ticks = UNIX_EPOCH.add(seconds.multiply(TICKS_PER_SECOND));
        return this.writeDate(date, ScePspDateTime.fromTicks(ticks)) ? 0 : 1;
    }

    @nativeFunction(0x27C4594C, 150)
    @nativeFunction(0xE86D8FC0, 660)
    @I32 sceRtcGetTime_t(@PTR date: Stream, @PTR seconds: Stream) {
        return this.writeUnixTime(date, seconds, false);
    }

    @nativeFunction(0xE1C93E47, 200)
    @nativeFunction(0x94225550, 660)
    @I32 sceRtcGetTime64_t(@PTR date: Stream, @PTR seconds: Stream) {
        return this.writeUnixTime(date, seconds, true);
    }

    private writeUnixTime(input: Stream, output: Stream, wide: boolean) {
        const date = this.readDate(input);
        if (!date || !this.validPointer(output, wide ? 8 : 4)) return 1;
        const seconds = divideUnsigned(date.getTotalMicroseconds().sub(UNIX_EPOCH), 1000000);
        if (wide) output.writeUInt64(seconds);
        else output.writeUInt32(seconds.lowUnsigned);
        return 0;
    }

    @nativeFunction(0xF006F264, 150)
    @nativeFunction(0x74772CCC, 660)
    @I32 sceRtcSetDosTime(@PTR output: Stream, @U32 packedTime: number) {
        const date = new ScePspDateTime();
        date.year = 1980 + (packedTime >>> 25);
        date.month = (packedTime >>> 21) & 15;
        date.day = (packedTime >>> 16) & 31;
        date.hour = (packedTime >>> 11) & 31;
        date.minute = (packedTime >>> 5) & 63;
        date.second = (packedTime & 31) * 2;
        return this.writeDate(output, date) ? 0 : 1;
    }

    @nativeFunction(0x36075567, 150)
    @nativeFunction(0xA4A5BF1B, 660)
    @I32 sceRtcGetDosTime(@PTR input: Stream, @PTR output: Stream) {
        const date = this.readDate(input);
        if (!date || !this.validPointer(output, 4)) return -1;
        if (date.year < 1980 || date.year >= 2108) {
            output.writeUInt32(date.year < 1980 ? 0 : 0xFF9FBF7D);
            return -1;
        }
        output.writeUInt32(((date.year - 1980) << 25) | ((date.month & 15) << 21) | ((date.day & 31) << 16) |
            ((date.hour & 31) << 11) | ((date.minute & 63) << 5) | ((date.second >>> 1) & 31));
        return 0;
    }

    @nativeFunction(0x7ACE4C04, 150)
    @nativeFunction(0xCEF8FE8E, 660)
    @I32 sceRtcSetWin32FileTime(@PTR output: Stream, @I64 value: Integer64) {
        const ticks = FILETIME_EPOCH.add(divideUnsigned(value, 10));
        return this.writeDate(output, ScePspDateTime.fromTicks(ticks)) ? 0 : -1;
    }

    @nativeFunction(0xCF561893, 150)
    @nativeFunction(0xB2B6578C, 660)
    @I32 sceRtcGetWin32FileTime(@PTR input: Stream, @U32 output: number) {
        const date = this.readDate(input);
        if (!date) return -1;
        const pointer = this.tickPointer(output);
        if (!pointer) return SceKernelErrors.ERROR_INVALID_VALUE;
        const ticks = date.getTotalMicroseconds().sub(FILETIME_EPOCH);
        if (date.year < 1 || date.year > 9999 || ticks.isNegative()) {
            pointer.writeUInt64(Integer64.ZERO);
            return SceKernelErrors.ERROR_INVALID_VALUE;
        }
        pointer.writeUInt64(ticks.multiply(FILETIME_UNITS_PER_TICK));
        return 0;
    }

    @nativeFunction(0xC663B3B9, 150)
    @nativeFunction(0x1A86F5FD, 660)
    @I32 sceRtcFormatRFC2822(@PTR output: Stream, @U32 input: number, @I32 timezone: number) {
        return this.formatDate(output, input, timezone, false);
    }

    @nativeFunction(0x0498FB3C, 150)
    @nativeFunction(0x1FCE9E23, 660)
    @I32 sceRtcFormatRFC3339(@PTR output: Stream, @U32 input: number, @I32 timezone: number) {
        return this.formatDate(output, input, timezone, true);
    }

    @nativeFunction(0x7DE6711B, 150)
    @nativeFunction(0x27FAEC90, 660)
    @I32 sceRtcFormatRFC2822LocalTime(@PTR output: Stream, @U32 input: number) {
        return this.formatDate(output, input, this.localOffset, false);
    }

    @nativeFunction(0x27F98543, 150)
    @nativeFunction(0x8DED141A, 660)
    @I32 sceRtcFormatRFC3339LocalTime(@PTR output: Stream, @U32 input: number) {
        return this.formatDate(output, input, this.localOffset, true);
    }

    private formatDate(output: Stream, input: number, timezone: number, iso: boolean) {
        const pointer = this.tickPointer(input);
        if (!pointer) return -1;
        const ticks = pointer.readInt64().add(Integer64.fromInt(timezone).multiply(TICKS_PER_MINUTE));
        const date = ScePspDateTime.fromTicks(ticks);
        const hours = Math.floor(Math.abs(timezone) / 60);
        const minutes = Math.abs(timezone) % 60;
        const sign = timezone < 0 ? '-' : '+';
        const time = sprintf('%02d:%02d:%02d', date.hour, date.minute, date.second);
        let text: string;
        if (iso) {
            const offset = timezone === 0 ? 'Z' : sprintf('%s%02d:%02d', sign, hours, minutes);
            text = sprintf('%04d-%02d-%02dT%s.00%s', date.year, date.month, date.day, time, offset);
        } else {
            const weekday = this.context.rtc.getDayOfWeek(date.year, date.month, date.day);
            text = sprintf('%s, %02d %s %04d %s %s%02d%02d', WEEKDAY_NAMES[weekday], date.day, MONTH_NAMES[date.month - 1],
                date.year, time, sign, hours, minutes);
        }
        if (!this.validPointer(output, text.length + 1)) return -1;
        output.writeStringz(text);
        return 0;
    }

    @nativeFunction(0xDFBC5F16, 150)
    @nativeFunction(0xC3A806EE, 660)
    @I32 sceRtcParseDateTime(@U32 output: number, @STRING input: string | null) {
        const pointer = this.tickPointer(output);
        if (!pointer || !input) return -1;
        const date = new ScePspDateTime();
        let offset = 0;
        const iso = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{0,6}))?(Z|([+-])(\d{2}):(\d{2}))$/.exec(input);
        if (iso) {
            const [, year, month, day, hour, minute, second, fraction = '', zone, sign, offsetHours, offsetMinutes] = iso;
            [date.year, date.month, date.day, date.hour, date.minute, date.second] = [year, month, day, hour, minute, second].map(Number);
            date.microseconds = Number(fraction) * 10 ** (6 - fraction.length);
            if (zone !== 'Z') offset = (sign === '-' ? -1 : 1) * (Number(offsetHours) * 60 + Number(offsetMinutes));
        } else {
            const rfc = /^[^ ,]+, (\d{2}) ([A-Za-z]{3}) (\d{4}) (\d{2}):(\d{2}):(\d{2}) ([+-])(\d{2})(\d{2})$/.exec(input);
            if (!rfc) return -1;
            const [, day, month, year, hour, minute, second, sign, offsetHours, offsetMinutes] = rfc;
            date.month = MONTH_NAMES.indexOf(month) + 1;
            if (date.month === 0) return -1;
            [date.year, date.day, date.hour, date.minute, date.second] = [year, day, hour, minute, second].map(Number);
            offset = (sign === '-' ? -1 : 1) * (Number(offsetHours) * 60 + Number(offsetMinutes));
        }
        const ticks = date.getTotalMicroseconds().sub(Integer64.fromInt(offset).multiply(TICKS_PER_MINUTE));
        pointer.writeUInt64(ticks);
        return 0;
    }

	@nativeFunction(0x4CFA57B0, 150)
    @I32 sceRtcGetCurrentClock(@U32 dateAddress: number, @I32 timezone: number) {
		const microseconds = this.context.rtc.getCurrentUnixMicroseconds();
		const date = ScePspDateTime.fromDate(new Date(microseconds / 1000 + timezone * 60 * 1000), true);
		date.microseconds = microseconds % 1000000;
        const pointer = this.context.memory.getPointerPointer<ScePspDateTime>(ScePspDateTime.struct, dateAddress)!
		pointer.write(date);

		return 0;
	}

    @nativeFunction(0xE7C27D1B, 150)
    @nativeFunction(0x9012B140, 660)
    @I32 sceRtcGetCurrentClockLocalTime(@U32 dateAddress: number) {
        return this.sceRtcGetCurrentClock(dateAddress, this.localOffset);
    }
}
