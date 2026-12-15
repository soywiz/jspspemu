import {Stream} from "../../global/stream";
import {PromiseFast} from "../../global/utils";
import {Vfs} from "./vfs";
import {EmulatorContext} from "../../emu/context";
import {SceKernelErrors} from "../SceKernelErrors";

export class EmulatorVfs extends Vfs {
	output = '';
	screenshot:Uint8Array|null = null;
    screenshotRequested = false;
    captureFrame?: () => Uint8Array;
    hasDisplay = false;

	constructor(public context:EmulatorContext) {
		super();
	}

	devctlAsync(command: EmulatorDevclEnum, input: Stream | null, output: Stream | null): number | PromiseFast<number> {
		switch (command) {
			case EmulatorDevclEnum.GetHasDisplay:
				if (output) output.writeInt32(Number(this.hasDisplay));
				break;
			case EmulatorDevclEnum.SendOutput:
                if (!input) return SceKernelErrors.ERROR_ERRNO_INVALID_ARGUMENT;
                const str = input.readString(input.length);
				this.output += str;
				this.context.onStdout.dispatch(str);
				return 0;
			case EmulatorDevclEnum.IsEmulator:
				return 0; // Running on emulator
			case EmulatorDevclEnum.EmitScreenshot:
                this.screenshotRequested = true;
                this.screenshot = this.captureFrame?.() ?? input?.toUInt8Array() ?? null;
				console.warn('emit screenshot!');
				return 0;
			default:
				throw (new Error(`Can't handle EmulatorVfs devctlAsync. Command '${command}'`));
		}

		return 0;
	}
}

export const enum EmulatorDevclEnum
{
	GetHasDisplay = 0x00000001,
	SendOutput = 0x00000002,
	IsEmulator = 0x00000003,
	SendCtrlData = 0x00000010,
	EmitScreenshot = 0x00000020,
}
