import {I32, nativeFunction, PTR, U32} from '../utils';
import {Stream} from "../../global/stream";
import {EmulatorContext} from "../../emu/context";
import {ButtonPreference, PspLanguages} from "../structs";
import {SceKernelErrors} from "../SceKernelErrors";

const enum ImposeParam {
    Volume = 0x1,
    Brightness = 0x2,
    Equalizer = 0x4,
    Mute = 0x8,
    VolumeLimit = 0x10,
    TimeFormat = 0x20,
    DateFormat = 0x40,
    Language = 0x80,
    BacklightOffTime = 0x200,
    SoundReduction = 0x400,
}

export class sceImpose {
    private umdPopup = 0;
    private backlightOffTime = 0;
    private status = 0;
    private changes = 0;
    private parameters?: Map<number, number>;

	constructor(private context: EmulatorContext) { }

    private get settings() {
        return this.parameters ??= new Map<number, number>([
            [ImposeParam.Volume, 30], [ImposeParam.Brightness, 3], [ImposeParam.Equalizer, 0],
            [ImposeParam.Mute, 0], [ImposeParam.VolumeLimit, 0], [ImposeParam.TimeFormat, 0],
            [ImposeParam.DateFormat, 0], [ImposeParam.SoundReduction, 0], [0x100, 0],
            [0x20000000, 0], [0x40000000, 0], [0x80000004, 0], [0x80000006, 0], [0x80000007, 0],
        ]);
    }

    getStatus() { return this.status ?? 0; }

    setStatus(status: number) {
        this.status = status;
        return 0;
    }

    @nativeFunction(0x8F6E3518, 150)
    @U32 sceImposeGetBacklightOffTime() { return this.backlightOffTime ?? 0; }

    @nativeFunction(0x967F6D4A, 150)
    @U32 sceImposeSetBacklightOffTime(@U32 time: number) {
        this.backlightOffTime = time;
        this.changes |= ImposeParam.BacklightOffTime;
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

    @nativeFunction(0x531C9778, 352)
    @nativeFunction(0x6F502C0A, 395)
    @nativeFunction(0x4B02F047, 501)
    @nativeFunction(0xC94AC8E2, 600)
    @nativeFunction(0x4C4DF719, 630)
    @nativeFunction(0xDC3BECFF, 660)
    @I32 sceImposeGetParam(@U32 param: number) {
        if (param === ImposeParam.Language) return this.context.config.language;
        if (param === ImposeParam.BacklightOffTime) return this.sceImposeGetBacklightOffTime();
        if (param === ImposeParam.Volume && this.settings.get(ImposeParam.Mute)) return 0;
        return this.settings.get(param) ?? SceKernelErrors.ERROR_INVALID_MODE;
    }

    @nativeFunction(0x810FB7FB, 352)
    @nativeFunction(0xD1E9019F, 501)
    @nativeFunction(0x3C318569, 660)
    @I32 sceImposeSetParam(@U32 param: number, @I32 value: number) {
        if ([ImposeParam.Mute, ImposeParam.VolumeLimit, 0x100, 0x80000004, 0x80000006].includes(param) &&
            (value < 0 || value > 1)) return SceKernelErrors.ERROR_INVALID_VALUE;
        if (param === ImposeParam.Volume && (value < 0 || value > 30)) return SceKernelErrors.ERROR_INVALID_VALUE;
        if (param === ImposeParam.Language) {
            if (value < PspLanguages.JAPANESE || value > PspLanguages.SIMPLIFIED_CHINESE) return SceKernelErrors.ERROR_INVALID_VALUE;
            this.context.config.language = value;
        } else if (param === ImposeParam.BacklightOffTime) {
            return this.sceImposeSetBacklightOffTime(value);
        } else if (this.settings.has(param)) {
            this.settings.set(param, value);
        } else {
            return SceKernelErrors.ERROR_INVALID_MODE;
        }
        if (param < 0x80000000) this.changes |= param;
        if (param === ImposeParam.Mute || param === ImposeParam.VolumeLimit) this.changes |= ImposeParam.Volume;
        return 0;
    }

    @nativeFunction(0xB415FC59, 150)
    @nativeFunction(0xCD1291FD, 395)
    @nativeFunction(0x0BBCA0BF, 501)
    @nativeFunction(0x55864BD7, 600)
    @nativeFunction(0x44F17A7A, 630)
    @nativeFunction(0x0F067E16, 660)
    @U32 sceImposeChanges() {
        const changes = this.changes ?? 0;
        this.changes = 0;
        return changes;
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

export class sceImpose_driver {
    constructor(private readonly context: EmulatorContext) { }

    private get impose() { return this.context.moduleManager.getByName('sceImpose').getInstance(sceImpose)!; }

    @nativeFunction(0x9C8C6C81, 100)
    @nativeFunction(0xC10C3D39, 380)
    @nativeFunction(0x8434B075, 395)
    @nativeFunction(0x4EFE93B1, 420)
    @nativeFunction(0xC860DB52, 500)
    @nativeFunction(0x01EF0650, 600)
    @nativeFunction(0x2462EFE4, 631)
    @nativeFunction(0xBB12F974, 660)
    @I32 sceImposeSetStatus(@I32 status: number) { return this.impose.setStatus(status); }

    @nativeFunction(0x1B6E3400, 100)
    @nativeFunction(0xE5CC539F, 380)
    @nativeFunction(0x2EC0246D, 395)
    @nativeFunction(0x5B7331D7, 420)
    @nativeFunction(0x04BC5517, 500)
    @nativeFunction(0xB3EAE8F0, 660)
    @I32 sceImposeGetStatus() { return this.impose.getStatus(); }
}
