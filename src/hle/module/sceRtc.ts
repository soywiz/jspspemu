import { SceKernelErrors } from '../SceKernelErrors';
import {Stream} from "../../global/stream";
import {Integer64} from "../../global/int64";
import {EmulatorContext} from "../../emu/context";
import {I32, I64, nativeFunction, PTR, U32} from "../utils";
import {ScePspDateTime} from "../structs";

export class sceRtc {
    constructor(private context: EmulatorContext) { }

    private tickPointer(address: number) {
        const memory = this.context.memory;
        if (!address || (address & 3) || !memory.isValidAddress(address + 7)) return null;
        const pointer = memory.getPointerStream(address, 8);
        return pointer === Stream.INVALID ? null : pointer;
    }

    @nativeFunction(0x9ED0AE87, 150)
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
    @I32 sceRtcTickAddTicks(@U32 destination: number, @U32 source: number, @I64 amount: Integer64) {
        return this.addTicks(destination, source, amount);
    }

    @nativeFunction(0xF2A4AFE5, 150)
    @I32 sceRtcTickAddSeconds(@U32 destination: number, @U32 source: number, @I64 amount: Integer64) {
        return this.addTicks(destination, source, amount, 1000000);
    }

    @nativeFunction(0xE6605BCA, 150)
    @I32 sceRtcTickAddMinutes(@U32 destination: number, @U32 source: number, @I64 amount: Integer64) {
        return this.addTicks(destination, source, amount, 60000000);
    }

    @nativeFunction(0x26D7A24A, 150)
    @I32 sceRtcTickAddHours(@U32 destination: number, @U32 source: number, @I32 amount: number) {
        return this.addTicks(destination, source, Integer64.fromInt(amount), 3600000000);
    }

    @nativeFunction(0xE51B4B7A, 150)
    @I32 sceRtcTickAddDays(@U32 destination: number, @U32 source: number, @I32 amount: number) {
        return this.addTicks(destination, source, Integer64.fromInt(amount), 86400000000);
    }

    @nativeFunction(0xCF3A2CA8, 150)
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
    @I32 sceRtcTickAddMonths(@U32 destination: number, @U32 source: number, @I32 amount: number) {
        return this.addMonths(destination, source, amount);
    }

    @nativeFunction(0x42842C77, 150)
    @I32 sceRtcTickAddYears(@U32 destination: number, @U32 source: number, @I32 amount: number) {
        return this.addMonths(destination, source, amount * 12);
    }

	@nativeFunction(0x3F7AD767, 150)
	@I32 sceRtcGetCurrentTick(@PTR tickPtr: Stream) {
		tickPtr.writeUInt64(ScePspDateTime.fromDate(new Date(), true).getTotalMicroseconds());
        return 0;
    }

	@nativeFunction(0x57726BC1, 150)
    @I32 sceRtcGetDayOfWeek(@I32 year: number, @I32 month: number, @I32 day: number) {
		return this.context.rtc.getDayOfWeek(year, month, day);
	}

	@nativeFunction(0x05EF322C, 150)
    @I32 sceRtcGetDaysInMonth(@I32 year: number, @I32 month: number) {
		return this.context.rtc.getDaysInMonth(year, month);
	}

	@nativeFunction(0x42307A17, 150)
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
    @I32 sceRtcSetTick(@PTR datePtr: Stream, @PTR ticksPtr: Stream) {
        const ticks = ticksPtr.readInt64();
        datePtr.writeStruct(ScePspDateTime.struct, ScePspDateTime.fromTicks(ticks));
		return 0;
	}

	@nativeFunction(0x6FF40ACC, 150)
    @I32 sceRtcGetTick(@PTR datePtr: Stream, @PTR ticksPtr: Stream) {
		try {
            const date = ScePspDateTime.struct.read(datePtr);
            ticksPtr.writeUInt64(date.getTotalMicroseconds());
			return 0;
		} catch (e) {
			return SceKernelErrors.ERROR_INVALID_VALUE;
		}
	}

	@nativeFunction(0x4CFA57B0, 150)
    @I32 sceRtcGetCurrentClock(@U32 dateAddress: number, @I32 timezone: number) {
		const date = new Date(Date.now() + timezone * 60 * 1000);
        const pointer = this.context.memory.getPointerPointer<ScePspDateTime>(ScePspDateTime.struct, dateAddress)!
		pointer.write(ScePspDateTime.fromDate(date, true));

		return 0;
	}

    @nativeFunction(0xE7C27D1B, 150)
    @nativeFunction(0x9012B140, 660)
    @I32 sceRtcGetCurrentClockLocalTime(@U32 dateAddress: number) {
        const pointer = this.context.memory.getPointerPointer<ScePspDateTime>(ScePspDateTime.struct, dateAddress)!
        pointer.write(ScePspDateTime.fromDate(new Date()));
        return 0;
    }
}
