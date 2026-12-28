import {I32, nativeFunction, STRING, U32, VOID} from "../utils";
import {EmulatorContext} from "../../emu/context";
import {Stream} from "../../global/stream";
import {SceKernelErrors} from "../SceKernelErrors";
import {EmulatorDevclEnum} from "../vfs/vfs_emulator";

const retailBoot = {dipswLow: 0, dipswHigh: 0, discMode: 'umd'};

export class KDebugForKernel {
	private sm1Operations = 0;
	private deci2pOperations = 0;

	constructor(private context: EmulatorContext) { }

	@nativeFunction(0x84F370BC, 150)
	@VOID Kprintf(@STRING format: string | null) {
		if (format === null) return;
		const message = Stream.fromSize(format.length);
		message.writeString(format);
		message.position = 0;
		this.context.fileManager.devctlAsync('emulator', EmulatorDevclEnum.SendOutput, message, null);
	}

	@nativeFunction(0x24C32559, 150)
	@nativeFunction(0x86010FCB, 660)
	@I32 sceKernelDipsw(@I32 bit: number) {
		if (bit < 0 || bit >= 64) return SceKernelErrors.ERROR_ERROR;
		const word = bit < 32 ? retailBoot.dipswLow : retailBoot.dipswHigh;
		return (word >>> (bit & 31)) & 1;
	}

	@nativeFunction(0x43F0F8AB, 150)
	@U32 sceKernelDipswLow32() { return retailBoot.dipswLow; }

	@nativeFunction(0x6CB0BDA4, 150)
	@U32 sceKernelDipswHigh32() { return retailBoot.dipswHigh; }

	@nativeFunction(0x47570AC5, 150)
	@I32 sceKernelIsToolMode() { return this.sceKernelDipsw(30) | this.sceKernelDipsw(28); }

	@nativeFunction(0xACF427DC, 150)
	@I32 sceKernelIsDevelopmentToolMode() { return this.sceKernelDipsw(30); }

	@nativeFunction(0xB41E2430, 150)
	@I32 sceKernelIsDVDMode() { return Number(retailBoot.discMode === 'dvd'); }

	@nativeFunction(0x27B23800, 150)
	@I32 sceKernelIsUMDMode() { return Number(retailBoot.discMode === 'umd'); }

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
