import {Memory} from "../../core/memory";
import {EmulatorContext} from "../../emu/context";
import {nativeFunction, U32, VOID} from "../utils";
import {UtilsForUser} from "./UtilsForUser";

export class UtilsForKernel {
	constructor(private context: EmulatorContext) { }

	@nativeFunction(0x34B9FA9E, 150)
	@U32 sceKernelDcacheWritebackInvalidateRange(@U32 pointer: number, @U32 size: number) {
		return UtilsForUser.writebackInvalidateDataRange(this.context.memory, pointer & Memory.MASK, size);
	}

	@nativeFunction(0xC2DF770E, 150)
	@VOID sceKernelIcacheInvalidateRange(@U32 address: number, @U32 size: number) {
		this.context.currentInstructionCache.invalidateGuestRange(address, size);
	}
}
