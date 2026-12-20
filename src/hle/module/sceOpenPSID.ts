import {EmulatorContext} from "../../emu/context";
import {I32, nativeFunction, U32} from "../utils";

// Use a stable virtual console ID, as in Jpcsp. The ad hoc MAC can change
// between boots and when the relay assigns an address.
const openPSID = Uint8Array.of(0x10, 0x02, 0xa3, 0x44, 0x13, 0xf5, 0x93, 0xb0,
	0xcc, 0x6e, 0xd1, 0x32, 0x27, 0x85, 0x0f, 0x9d);

export class sceOpenPSID {
	constructor(private context: EmulatorContext) { }

	@nativeFunction(0xC69BEBCE, 150)
	@I32 sceOpenPSIDGetOpenPSID(@U32 address: number) {
		const memory = this.context.memory;
		if (memory.isValidAddress(address) && memory.isValidAddress(address + openPSID.length - 1)) {
			memory.writeUint8Array(address, openPSID);
		}
		return 0;
	}
}
