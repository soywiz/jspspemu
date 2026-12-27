import {EmulatorContext} from "../../emu/context";
import {I32, nativeFunction, U32, VOID} from "../utils";

export class LoadCoreForKernel {
	constructor(private context: EmulatorContext) { }

	@nativeFunction(0xD8779AC6, 150)
	@VOID sceKernelIcacheClearAll() {
		this.context.currentInstructionCache.invalidateAll();
	}

	@nativeFunction(0xCCE4A157, 150)
	@I32 sceKernelFindModuleByUID(@I32 moduleID: number) {
		console.warn(`Not implemented sceKernelFindModuleByUID(${moduleID})`)
		return 0;
	}

	@nativeFunction(0x410084F9, 660)
	@U32 sceKernelGetModuleGPByAddressForKernel(@U32 address: number) {
		return this.context.moduleManager.findGuestModuleGp(address);
	}
}
