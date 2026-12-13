import {nativeFunction, STRING, VOID} from "../utils";
import {EmulatorContext} from "../../emu/context";
import {Stream} from "../../global/stream";
import {EmulatorDevclEnum} from "../vfs/vfs_emulator";

export class KDebugForKernel {
	constructor(private context: EmulatorContext) { }

	@nativeFunction(0x84F370BC, 150)
	@VOID Kprintf(@STRING format: string | null) {
		if (format === null) return;
		const message = Stream.fromSize(format.length);
		message.writeString(format);
		message.position = 0;
		this.context.fileManager.devctlAsync('emulator', EmulatorDevclEnum.SendOutput, message, null);
	}
}
