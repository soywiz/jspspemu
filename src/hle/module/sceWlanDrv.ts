import {EmulatorContext} from "../../emu/context";
import {SceKernelErrors} from "../SceKernelErrors";
import {BOOL, I32, nativeFunction, U32} from "../utils";

export class sceWlanDrv {
	constructor(private context: EmulatorContext) { }

	@nativeFunction(0xD7763699, 150)
	@BOOL sceWlanGetSwitchState() {
		return this.context.netManager.wlanSwitch !== 0;
	}

	@nativeFunction(0x93440B11, 150)
	@BOOL sceWlanDevIsPowerOn() { return this.context.netManager.wlanAvailable; }

	@nativeFunction(0x0C622081, 150)
	@I32 sceWlanGetEtherAddr(@U32 address: number) {
		const memory = this.context.memory;
		const mac = this.context.netManager.mac;
		if (!memory.isValidAddress(address) || memory.availableAfterAddress(address) < mac.length) {
			return SceKernelErrors.ERROR_WLAN_BAD_PARAMS;
		}
		memory.writeUint8Array(address, mac);
		return 0;
	}
}
