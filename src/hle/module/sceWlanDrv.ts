import {EmulatorContext} from "../../emu/context";
import type {Stream} from "../../global/stream";
import {SceKernelErrors} from "../SceKernelErrors";
import {BOOL, I32, nativeFunction, PTR, U32} from "../utils";
import {sceNetIfhandle} from "./sceNet";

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

export class sceWlanDrv_driver {
	constructor(private readonly context: EmulatorContext) { }

	private get gameMode() { return this.context.adhocControl?.gameModeData; }

	private get ifhandle() {
		return this.context.moduleManager.getByName('sceNetIfhandle').getInstance(sceNetIfhandle)!;
	}

	@nativeFunction(0x5E7C8D94, 100)
	@nativeFunction(0x0170721B, 370)
	@nativeFunction(0xD7E667BE, 380)
	@nativeFunction(0xC7F93C77, 395)
	@nativeFunction(0xF1A5969B, 420)
	@nativeFunction(0x51A1FFED, 500)
	@nativeFunction(0x5490B8AD, 570)
	@nativeFunction(0x0BF346A0, 600)
	@nativeFunction(0xF716121C, 630)
	@nativeFunction(0x7C0EC2A9, 660)
	@BOOL sceWlanDevIsGameMode() { return this.gameMode?.active === true; }

	@nativeFunction(0x5ED4049A, 100)
	@nativeFunction(0x62E9A7BF, 370)
	@nativeFunction(0xCE403D65, 380)
	@nativeFunction(0xA8DF2FD7, 395)
	@nativeFunction(0xC2E2334D, 420)
	@nativeFunction(0x37BE21B1, 500)
	@nativeFunction(0x72FD44AD, 570)
	@nativeFunction(0x3D711BC5, 600)
	@nativeFunction(0xBC9B8124, 630)
	@nativeFunction(0xED79DCD4, 660)
	@I32 sceWlanGPPrevEstablishActive(@PTR mac: Stream | null) {
		if (!mac || mac.available < 6) return -1;
		return this.gameMode?.getMemberId(mac.readBytes(6)) ?? -1;
	}

	@nativeFunction(0xB4D7CB74, 100)
	@nativeFunction(0x12CAE6BA, 370)
	@nativeFunction(0x9745FA20, 380)
	@nativeFunction(0x0D09CD08, 395)
	@nativeFunction(0x88052050, 420)
	@nativeFunction(0xE67AD7A2, 500)
	@nativeFunction(0xF7718A36, 570)
	@nativeFunction(0x366CCF1D, 600)
	@nativeFunction(0x233AE2A1, 630)
	@nativeFunction(0xEEC2F8AB, 660)
	@I32 sceWlanGPSend(@I32 _unused: number, @PTR buffer: Stream | null, @I32 length: number) {
		return this.gameMode?.sendDriverFrame(buffer, length) ?? SceKernelErrors.ERROR_WLAN_NOT_IN_GAMEMODE;
	}

	@nativeFunction(0xA447103A, 100)
	@nativeFunction(0xEA4F9C43, 370)
	@nativeFunction(0xDF8D1B04, 380)
	@nativeFunction(0xF97574AD, 395)
	@nativeFunction(0xB73CEA40, 420)
	@nativeFunction(0xCB89954F, 500)
	@nativeFunction(0xBD4CFF28, 570)
	@nativeFunction(0x45F6A2B1, 600)
	@nativeFunction(0xCE05454D, 630)
	@nativeFunction(0x04DBA413, 660)
	@I32 sceWlanGPRecv(@I32 id: number, @PTR buffer: Stream | null, @I32 length: number, @PTR info: Stream | null) {
		return this.gameMode?.receiveDriverFrame(id, buffer, length, info) ?? SceKernelErrors.ERROR_WLAN_NOT_IN_GAMEMODE;
	}

	@nativeFunction(0xEB3235B5, 200)
	@nativeFunction(0x98319D9B, 370)
	@nativeFunction(0x1D3B8C36, 380)
	@nativeFunction(0x6FAFE782, 395)
	@nativeFunction(0x7F5073DF, 420)
	@nativeFunction(0x6609EF6A, 500)
	@nativeFunction(0xFFC6684A, 570)
	@nativeFunction(0x0851A79C, 600)
	@nativeFunction(0x49BEAA1D, 630)
	@nativeFunction(0x325F7172, 660)
	@I32 sceWlanSetDropRate(@U32 rate: number, @U32 duration: number) {
		return this.ifhandle.sceNetSetDropRate(rate, duration);
	}

	@nativeFunction(0x44A99F9D, 200)
	@nativeFunction(0xBD4513AD, 370)
	@nativeFunction(0x3E12C4EF, 380)
	@nativeFunction(0xC9404840, 395)
	@nativeFunction(0xF59A5387, 420)
	@nativeFunction(0x1813A241, 500)
	@nativeFunction(0xC9FBF399, 570)
	@nativeFunction(0x932CDA77, 600)
	@nativeFunction(0x417E6DB2, 630)
	@nativeFunction(0xB6A9700D, 660)
	@I32 sceWlanGetDropRate(@U32 rate: number, @U32 duration: number) {
		return this.ifhandle.sceNetGetDropRate(rate, duration);
	}

	@nativeFunction(0xFBD385FB, 200)
	@nativeFunction(0x96CD9F23, 370)
	@nativeFunction(0x5DFD892B, 380)
	@nativeFunction(0x5B4D25FD, 395)
	@nativeFunction(0xF4EF0829, 420)
	@nativeFunction(0xE9D48FD7, 500)
	@nativeFunction(0xEFA85080, 570)
	@nativeFunction(0xBB7FD8ED, 600)
	@nativeFunction(0x6210C394, 630)
	@nativeFunction(0x2519EAA7, 660)
	@BOOL sceWlanDropCheck() { return this.ifhandle.shouldDropPacket(); }
}
