import {ecdsa, weierstrass} from '@noble/curves/abstract/weierstrass.js';
import {sha1} from '@noble/hashes/legacy.js';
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
const dnasOperationFailed = 0x80530300;

// KIRK's public ECDSA verification curve and uncompressed point encoding.
const ddrdbVerifier = ecdsa(weierstrass({
	p: BigInt('0xffffffffffffffff00000001ffffffffffffffff'),
	a: BigInt('0xffffffffffffffff00000001fffffffffffffffc'),
	b: BigInt('0xa68bedc33418029c1d3ce33b9a321fccbb9e0f0b'),
	n: BigInt('0xfffffffffffffffeffffb5ae3c523e63944f2127'),
	h: BigInt(1),
	Gx: BigInt('0x128ec4256487fd8fdf64e2437bc0a1f6d5afde2c'),
	Gy: BigInt('0x5958557eb1db001260425524dbc379d5ac5f4adf'),
}), sha1);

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
		if (size > 2048 || (size !== 0 && !memory.isValidRange(data, size)) || !memory.isValidRange(output, 20)) return dnasOperationFailed;
		const input = size === 0 ? null : memory.getPointerStream(data, size);
		return sha1Hash.digest(input, size, memory.getPointerStream(output, 20)) === 0 ? 0 : dnasOperationFailed;
	}

	@nativeFunction(0xE27CE4CB, 200)
	@I32 sceDdrdbSigvry(@U32 key: number, @U32 digest: number, @U32 signature: number, @MEMORY memory: Memory) {
		if (!memory.isValidRange(key, 40) || !memory.isValidRange(digest, 20) || !memory.isValidRange(signature, 40)) {
			return dnasOperationFailed;
		}
		const point = new Uint8Array(41);
		point[0] = 4;
		point.set(memory.getPointerU8Array(key, 40), 1);
		const valid = ddrdbVerifier.verify(memory.getPointerU8Array(signature, 40), memory.getPointerU8Array(digest, 20), point,
			{prehash: false, lowS: false});
		return valid ? 0 : dnasOperationFailed;
	}
}
