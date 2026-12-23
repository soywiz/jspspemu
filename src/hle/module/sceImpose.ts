import {nativeFunction, PTR, U32} from '../utils';
import {Stream} from "../../global/stream";
import {EmulatorContext} from "../../emu/context";
import {ButtonPreference, PspLanguages} from "../structs";

export class sceImpose {
    private umdPopup = 0;
    private backlightOffTime = 0;

	constructor(private context: EmulatorContext) { }

    @nativeFunction(0x8F6E3518, 150)
    @U32 sceImposeGetBacklightOffTime() { return this.backlightOffTime ?? 0; }

    @nativeFunction(0x967F6D4A, 150)
    @U32 sceImposeSetBacklightOffTime(@U32 time: number) {
        this.backlightOffTime = time;
        return 0;
    }

    // For ordinary PSP games the system handles HOME.
    @nativeFunction(0x9BA61B49, 150)
    @U32 sceImpose_9BA61B49() { return 0; }

    @nativeFunction(0x72189C48, 150)
    @U32 sceImposeSetUMDPopup(@U32 mode: number) {
        this.umdPopup = mode;
        return 0;
    }

    @nativeFunction(0xE0887BC8, 150)
    @U32 sceImposeGetUMDPopup() {
        return this.umdPopup ?? 0;
    }

	@nativeFunction(0x8C943191, 150)
    @nativeFunction(0x869EB4A8, 395)
    @nativeFunction(0xA516434B, 501)
    @nativeFunction(0x4D849B71, 600)
    @nativeFunction(0xEBC850AC, 630)
    @nativeFunction(0x5557F4E2, 660)
	@U32 sceImposeGetBatteryIconStatus(@PTR isChargingPointer: Stream, @PTR iconStatusPointer: Stream) {
		isChargingPointer.writeInt32(this.context.battery.chargingType);
		iconStatusPointer.writeInt32(this.context.battery.iconStatus);
		return 0;
	}

	@nativeFunction(0x36AA6E91, 150)
    @U32 sceImposeSetLanguageMode(@U32 language: PspLanguages, @U32 buttonPreference: ButtonPreference) {
		this.context.config.language = language;
		this.context.config.buttonPreference = buttonPreference;
		return 0;
	}

	@nativeFunction(0x24FD7BCF, 150)
    @U32 sceImposeGetLanguageMode(@PTR languagePtr: Stream, @PTR buttonPreferencePtr: Stream) {
		languagePtr.writeUInt32(this.context.config.language);
		buttonPreferencePtr.writeUInt32(this.context.config.buttonPreference);
		return 0;
	}
}
