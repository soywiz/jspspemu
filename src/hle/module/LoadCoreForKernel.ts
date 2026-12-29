import {EmulatorContext} from "../../emu/context";
import {I32, nativeFunction, STRING, U32, VOID} from "../utils";

export class LoadCoreForKernel {
	constructor(private context: EmulatorContext) { }

	// The 6.60 loader implements this export as an inert successful call.
	@nativeFunction(0x1915737F, 660)
	@I32 sceKernelMaskLibraryEntries() { return 0; }

	@nativeFunction(0xC99DD47A, 150)
	@nativeFunction(0x696594C8, 660)
	@U32 sceKernelQueryLoadCoreCB() {
		return this.context.moduleManager.getLoadCoreControlBlock();
	}

	@nativeFunction(0xD8779AC6, 150)
	@VOID sceKernelIcacheClearAll() {
		this.context.currentInstructionCache.invalidateGuestAll();
	}

	@nativeFunction(0xCCE4A157, 150)
	@nativeFunction(0x40972E6E, 660)
	@U32 sceKernelFindModuleByUID(@I32 id: number) {
		return this.context.moduleManager.getGuestModuleDescriptor(id);
	}

	@nativeFunction(0xCF8A41B1, 150)
	@nativeFunction(0xF6B1BF0F, 660)
	@U32 sceKernelFindModuleByName(@STRING name: string | null) {
		if (name === null) return 0;
		const manager = this.context.moduleManager;
		return manager.getGuestModuleDescriptor(manager.findGuestModuleIdByName(name, true));
	}

	@nativeFunction(0xFB8AE27D, 150)
	@nativeFunction(0xBC99C625, 660)
	@U32 sceKernelFindModuleByAddress(@U32 address: number) {
		const manager = this.context.moduleManager;
		return manager.getGuestModuleDescriptor(manager.findGuestModuleIdBySegment(address));
	}

	@nativeFunction(0x410084F9, 660)
	@U32 sceKernelGetModuleGPByAddressForKernel(@U32 address: number) {
		const manager = this.context.moduleManager;
		const id = manager.findGuestModuleIdBySegment(address);
		return id === undefined ? 0 : manager.getGuestModule(id)!.moduleInfo.gp;
	}
}
