import {Stream} from "../../global/stream";
import {EmulatorContext} from "../../emu/context";
import {nativeFunction, PTR, U32} from "../utils";

export class sceHprm {
	constructor(private context: EmulatorContext) { }

    // The virtual headphone jack has no remote control or headset microphone.
    @nativeFunction(0x208DB1BD, 150)
    @U32 sceHprmIsRemoteExist() { return 0; }

    @nativeFunction(0x219C58F1, 150)
    @U32 sceHprmIsMicrophoneExist() { return 0; }

    @nativeFunction(0x7E69EDA4, 150)
    @U32 sceHprmIsHeadphoneExist() { return this.sceHprmGetHpDetect(); }

    @nativeFunction(0x71B5FB67, 150)
    @U32 sceHprmGetHpDetect() { return Number(Boolean(this.context.headphoneConnected)); }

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
    @nativeFunction(0xF0AA1FB9, 371)
    @nativeFunction(0x8C728076, 372)
    @nativeFunction(0xA6E8D4F0, 395)
    @nativeFunction(0x605DEA7A, 503)
    @nativeFunction(0x5FC5E53B, 600)
    @nativeFunction(0xA3A87975, 631)
    @nativeFunction(0xE9B776BE, 660)
    @U32 sceHprmReadLatch(@U32 address: number) {
        return this.sceHprmPeekLatch(address);
    }

	@nativeFunction(0x1910B327, 150)
    @U32 sceHprmPeekCurrentKey(@PTR PspHprmKeysEnumKeyPtr: Stream) {
		PspHprmKeysEnumKeyPtr.writeInt32(0);
		return 0;
	}
}
