import {Stream} from "../../global/stream";
import {EmulatorContext} from "../../emu/context";
import {nativeFunction, PTR, U32} from "../utils";

export class sceHprm {
	constructor(private context: EmulatorContext) { }

    @nativeFunction(0x2BCEC83E, 150)
    @U32 sceHprmPeekLatch(@U32 address: number) {
        // No headset remote attached. Both calls report empty make/break/press/release masks.
        const memory = this.context.memory;
        if (!(address & 3) && memory.isValidAddress(address) && memory.isValidAddress(address + 15)) {
            memory.memset(address, 0, 16);
        }
        return 0;
    }

    @nativeFunction(0x40D2F9F0, 150)
    @U32 sceHprmReadLatch(@U32 address: number) {
        return this.sceHprmPeekLatch(address);
    }

	@nativeFunction(0x1910B327, 150)
    @U32 sceHprmPeekCurrentKey(@PTR PspHprmKeysEnumKeyPtr: Stream) {
		PspHprmKeysEnumKeyPtr.writeInt32(0);
		return 0;
	}
}
