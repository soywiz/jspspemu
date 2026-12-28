import {CPUSTATE, I32, nativeFunction, U32, VOID} from "../utils";
import {CpuSpecialAddresses, CpuState} from "../../core/cpu/cpu_core";
import {CpuExecutor} from "../../core/cpu/cpu_executor";
import {EmulatorContext} from "../../emu/context";
import {Stream} from "../../global/stream";
import {SceKernelErrors} from "../SceKernelErrors";
import {EmulatorDevclEnum} from "../vfs/vfs_emulator";

const kprintfDipsw = 56;
const userWritableDipswBits = new Set([10, 11, 12, 17, 18, 19, 20, 24, 49, 51]);

export class KDebugForKernel {
	private sm1Operations = 0;
	private deci2pOperations = 0;
	private dipswLow = 0;
	private dipswHigh = 0;
	private dvdMode?: boolean;
	private kprintfHandler?: {address: number; work: number; gp: number};

	constructor(private context: EmulatorContext) { }

	@nativeFunction(0x84F370BC, 150)
	@I32 Kprintf(@CPUSTATE state: CpuState, @U32 formatAddress: number) {
		const result = this.dispatchKprintf(state, formatAddress, false);
		if (result !== undefined) return result;
		const format = state.memory.getPointerStream(formatAddress)?.readStringz();
		if (format === undefined) return 0;
		const message = Stream.fromSize(format.length);
		message.writeString(format);
		message.position = 0;
		this.context.fileManager.devctlAsync('emulator', EmulatorDevclEnum.SendOutput, message, null);
		return 0;
	}

	@nativeFunction(0x7CEB2C09, 150)
	@nativeFunction(0xE201A0D8, 660)
	@VOID sceKernelRegisterKprintfHandler(@CPUSTATE state: CpuState, @U32 address: number, @U32 work: number) {
		this.kprintfHandler = address ? {address, work, gp: state.GP} : undefined;
	}

	dispatchKprintf(state: CpuState, format: number, userMode: boolean): number | undefined {
		const handler = this.kprintfHandler;
		if (!handler) return undefined;
		const {memory} = state;
		if (userMode && (format >= 0x80000000 || (format !== 0 && !memory.isValidRange(format, 1)))) {
			return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR;
		}
		if (!this.sceKernelDipsw(kprintfDipsw)) return 0;

		// PSP EABI va_list starts with the seven remaining integer argument
		// registers, saved immediately before the caller's stack arguments.
		const stack = state.SP >>> 0;
		const frame = stack - 32;
		const args = stack - 28;
		if ((handler.address & 3) || !memory.isValidRange(handler.address, 4) ||
			(stack & 7) || !memory.isValidRange(frame, 32)) {
			return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR;
		}
		for (let index = 0; index < 7; index++) memory.sw(args + index * 4, state.getGPR(5 + index));

		const interrupts = state.IC;
		state.IC = 0;
		try {
			return state.preserveRegisters(() => {
				state.SP = frame;
				state.GP = handler.gp;
				state.RA = CpuSpecialAddresses.EXIT_INTERRUPT;
				state.setGPR(4, handler.work);
				state.setGPR(5, format);
				state.setGPR(6, args);
				state.setGPR(7, Number(userMode));
				state.setPC(handler.address);
				CpuExecutor.executeAtPC(state);
				return state.V0;
			});
		} finally {
			state.IC = interrupts;
		}
	}

	@nativeFunction(0x24C32559, 150)
	@nativeFunction(0x86010FCB, 660)
	@I32 sceKernelDipsw(@I32 bit: number) {
		if (bit < 0 || bit >= 64) return SceKernelErrors.ERROR_ERROR;
		const word = bit < 32 ? this.sceKernelDipswLow32() : this.sceKernelDipswHigh32();
		return (word >>> (bit & 31)) & 1;
	}

	@nativeFunction(0x43F0F8AB, 150)
	@U32 sceKernelDipswLow32() { return this.dipswLow ?? 0; }

	@nativeFunction(0xD636B827, 150)
	@U32 sceKernelDipswAll() { return this.sceKernelDipswLow32(); }

	@nativeFunction(0x6CB0BDA4, 150)
	@U32 sceKernelDipswHigh32() { return this.dipswHigh ?? 0; }

	@nativeFunction(0x5282DD5E, 150)
	@nativeFunction(0xB20CABDB, 660)
	@I32 sceKernelDipswSet(@CPUSTATE state: CpuState, @U32 bit: number) { return this.writeDipsw(state, bit, true); }

	@nativeFunction(0xEE75658D, 200)
	@nativeFunction(0xEFF672D1, 660)
	@I32 sceKernelDipswClear(@CPUSTATE state: CpuState, @U32 bit: number) { return this.writeDipsw(state, bit, false); }

	private writeDipsw(state: CpuState, bit: number, enabled: boolean) {
		if (bit >= 64 || (state.thread && !state.thread.isKernelMode && !userWritableDipswBits.has(bit))) {
			return SceKernelErrors.ERROR_ERROR;
		}
		const previous = this.sceKernelDipsw(bit);
		const mask = 1 << (bit & 31);
		const update = (word: number) => enabled ? word | mask : word & ~mask;
		if (bit < 32) this.dipswLow = update(this.sceKernelDipswLow32());
		else this.dipswHigh = update(this.sceKernelDipswHigh32());
		return previous;
	}

	@nativeFunction(0x47570AC5, 150)
	@I32 sceKernelIsToolMode() { return this.sceKernelDipsw(30) | this.sceKernelDipsw(28); }

	@nativeFunction(0xACF427DC, 150)
	@I32 sceKernelIsDevelopmentToolMode() { return this.sceKernelDipsw(30); }

	@nativeFunction(0xB41E2430, 150)
	@I32 sceKernelIsDVDMode() { return Number(this.dvdMode ??= Boolean(this.sceKernelIsToolMode() && this.sceKernelDipsw(16))); }

	@nativeFunction(0x27B23800, 150)
	@I32 sceKernelIsUMDMode() { return 1 - this.sceKernelIsDVDMode(); }

	@nativeFunction(0x02668C61, 150)
	@I32 sceKernelSm1RegisterOperations(@U32 operations: number) {
		if (operations && !this.context.memory.isValidRange(operations, 60)) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR;
		this.sm1Operations = operations;
		return 0;
	}

	@nativeFunction(0xE892D9A1, 150)
	@U32 sceKernelSm1ReferOperations() { return this.sm1Operations ?? 0; }

	@nativeFunction(0x604276EB, 150)
	@I32 sceKernelDeci2pRegisterOperations(@U32 operations: number) {
		this.deci2pOperations = operations;
		return 0;
	}

	@nativeFunction(0xF339073C, 150)
	@U32 sceKernelDeci2pReferOperations() { return this.deci2pOperations ?? 0; }
}
