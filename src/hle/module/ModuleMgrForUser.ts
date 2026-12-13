import {sprintf} from "../../global/utils";
import {Stream} from "../../global/stream";
import {EmulatorContext} from "../../emu/context";
import {I32, nativeFunction, PTR, STRING, THREAD, U32} from "../utils";
import {Thread} from "../manager/thread";
import {SceKernelErrors} from "../SceKernelErrors";

export class ModuleMgrForUser {
	constructor(private context: EmulatorContext) { }

	@nativeFunction(0xD1FF982A, 150)
    @U32 sceKernelStopModule() {
		return 0;
	}

	@nativeFunction(0x2E0911AA, 150)
	@U32 sceKernelUnloadModule(@I32 id: number) {
		return 0;
	}

	@nativeFunction(0xD675EBB8, 150)
    @U32 sceKernelSelfStopUnloadModule(@I32 status: number, @I32 argsize: number, @I32 argp: number, @THREAD thread: Thread) {
		thread.exitStatus = status;
		thread.stop('sceKernelSelfStopUnloadModule');
		thread.state.throwEndCycles();
	}

	@nativeFunction(0xCC1D3699, 150)
    @U32 sceKernelStopUnloadSelfModule(@I32 argsize: number, @I32 argp: number, @I32 optionsAddress:number, @THREAD thread: Thread) {
		throw new Error("sceKernelStopUnloadSelfModule");
	}

	@nativeFunction(0x977DE386, 150)
	@U32 sceKernelLoadModule(@STRING path: string, @U32 flags: number, @PTR sceKernelLMOption: Stream) {
		console.warn(sprintf('Not implemented ModuleMgrForUser.sceKernelLoadModule("%s", %d)', path, flags));
		return 0x08900000;
	}

	@nativeFunction(0x50F0C1EC, 150)
    @U32 sceKernelStartModule(@I32 moduleId: number, @I32 argumentSize: number, @U32 argumentPointer: number, @PTR status:Stream, @PTR sceKernelSMOption:Stream) {
		console.warn(sprintf('Not implemented ModuleMgrForUser.sceKernelStartModule(%d, %d, %d)', moduleId, argumentSize, argumentPointer));
		return 0;
	}

	@nativeFunction(0xD8B73127, 150)
    @U32 sceKernelGetModuleIdByAddress(@U32 address: number) {
		if (address >= 0x80000000) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR;
		return this.context.moduleManager.findGuestModuleId(address) ?? SceKernelErrors.ERROR_KERNEL_UNKNOWN_MODULE;
	}

	@nativeFunction(0xF0A26395, 150)
    @U32 sceKernelGetModuleId(@THREAD thread: Thread) {
		return this.sceKernelGetModuleIdByAddress(thread.state.RA);
	}

	@nativeFunction(0x644395E2, 150)
	@U32 sceKernelGetModuleIdList(@U32 list: number, @I32 bytes: number, @U32 count: number) {
		const ids = this.context.moduleManager.getGuestModuleIds();
		const written = Math.min(ids.length, Math.ceil(bytes / 4));
		if (bytes < 0 || !this.validUserRange(list, Math.max(bytes, written * 4)) || !this.validUserRange(count, 4)) {
			return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR;
		}
		const memory = this.context.memory;
		for (let index = 0; index < written; index++) memory.writeInt32(list + index * 4, ids[index]);
		memory.writeInt32(count, ids.length);
		return 0;
	}

	private validUserRange(address: number, bytes: number) {
		const memory = this.context.memory;
		return address < 0x80000000 && memory.isValidAddress(address) && memory.availableAfterAddress(address) >= bytes;
	}

	@nativeFunction(0xB7F46618, 150)
    @U32 sceKernelLoadModuleByID(@U32 fileId: number, @U32 flags: number, @PTR sceKernelLMOption: Stream) {
		console.warn(sprintf('Not implemented ModuleMgrForUser.sceKernelLoadModuleByID(%d, %08X)', fileId, flags));
		return 0;
	}
}
