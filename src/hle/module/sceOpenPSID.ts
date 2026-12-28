import type {Memory} from "../../core/memory";
import {EmulatorContext} from "../../emu/context";
import type {Stream} from "../../global/stream";
import {SceKernelErrors} from "../SceKernelErrors";
import {sha1Hash} from "../manager/hash";
import {I32, MEMORY, nativeFunction, PTR, U32} from "../utils";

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

export class sceOpenPSID_driver {
	@nativeFunction(0x19D579F0, 150)
	@I32 sceOpenPSIDGetPSID(@PTR output: Stream | null, @U32 _mode: number) {
		if (!output || output.available < openPSID.length) return SceKernelErrors.ERROR_INVALID_POINTER;
		output.writeBytes(openPSID);
		return 0;
	}
}

export class sceDdrdb_driver {
	@nativeFunction(0x40CB752A, 200)
	@I32 sceDdrdbHash(@U32 data: number, @U32 size: number, @U32 output: number, @MEMORY memory: Memory) {
		const operationFailed = 0x80530300;
		if (size > 2048 || (size !== 0 && !memory.isValidRange(data, size)) || !memory.isValidRange(output, 20)) return operationFailed;
		const input = size === 0 ? null : memory.getPointerStream(data, size);
		return sha1Hash.digest(input, size, memory.getPointerStream(output, 20)) === 0 ? 0 : operationFailed;
	}
}
