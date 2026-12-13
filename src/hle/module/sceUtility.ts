import { SceKernelErrors } from '../SceKernelErrors';

import {AcceptCallbacks} from "../../global/utils";
import {Stream} from "../../global/stream";
import {
    Int32,
    Struct,
    StructInt32, StructMember,
    StructStructArray, StructStructStringz, StructStructUtf8Stringz, StructUInt32, StructUInt8,
    UInt8
} from "../../global/struct";
import {MathUtils} from "../../global/math";
import {EmulatorContext} from "../../emu/context";
import {Psf} from "../../format/psf";
import {Thread} from "../manager/thread";
import {I32, nativeFunction, PTR, THREAD, U32} from "../utils";
import {FileOpenFlags} from "../vfs/vfs";
import {VfsError} from "../vfs/errors";
import {EmulatorUI} from "../../ui/emulator_ui";
import {PspLanguages} from "../structs";

export class sceUtility {
	constructor(private context: EmulatorContext) { }

	private currentStep: DialogStepEnum = DialogStepEnum.NONE;
	private savedata?: SavedataDialog;
	private readonly loadedModules = new Set<PspModule>();

	@nativeFunction(0x2A2B3DE0, 150)
	@U32 sceUtilityLoadModule(@I32 module: PspModule, @THREAD thread: Thread) {
		const result = this.loadModule(module, false);
		return this.finishModuleChange(thread, module === PspModule.PSP_MODULE_AV_MECORE ? 130 : 25000, result);
	}

	@nativeFunction(0xE49BFE92, 150)
	@U32 sceUtilityUnloadModule(@I32 module: PspModule, @THREAD thread: Thread) {
		const result = this.unloadModule(module, false);
		return this.finishModuleChange(thread, module === PspModule.PSP_MODULE_AV_MECORE ? 110 : 400, result);
	}

	private loadModule(module: PspModule, av: boolean) {
		if (PspModule[module] === undefined) return av ? SceKernelErrors.ERROR_AV_MODULE_BAD_ID : SceKernelErrors.ERROR_MODULE_BAD_ID;
		if (this.loadedModules.has(module)) return av ? SceKernelErrors.ERROR_AV_MODULE_ALREADY_LOADED : SceKernelErrors.ERROR_MODULE_ALREADY_LOADED;
		if (moduleDependencies[module]?.some(dependency => !this.loadedModules.has(dependency))) {
			return SceKernelErrors.ERROR_KERNEL_LIBRARY_NOT_FOUND;
		}
		this.loadedModules.add(module);
		return 0;
	}

	private unloadModule(module: PspModule, av: boolean) {
		if (PspModule[module] === undefined) return av ? SceKernelErrors.ERROR_AV_MODULE_BAD_ID : SceKernelErrors.ERROR_MODULE_BAD_ID;
		if (!this.loadedModules.delete(module)) return av ? SceKernelErrors.ERROR_AV_MODULE_NOT_LOADED : SceKernelErrors.ERROR_MODULE_NOT_LOADED;
		return 0;
	}

	private finishModuleChange(thread: Thread, microseconds: number, result: number) {
		if (thread.state.insideInterrupt || !thread.state.IC || !thread.manager.dispatchEnabled) return result;
		return thread.delay(microseconds, AcceptCallbacks.NO, result);
	}

    @nativeFunction(0x50C4CD57, 150)
    @U32 sceUtilitySavedataInitStart(@PTR pointer: Stream | null) {
        if (this.savedata) return SceKernelErrors.ERROR_UTILITY_INVALID_STATUS;
        if (!pointer || pointer.available < 4) return SceKernelErrors.ERROR_UTILITY_INVALID_PARAM_ADDR;
        const size = pointer.clone().readUInt32();
        if (size !== 1480 && size !== 1500 && size !== 1536) return SceKernelErrors.ERROR_UTILITY_INVALID_PARAM_SIZE;
        if (size > pointer.available) return SceKernelErrors.ERROR_UTILITY_INVALID_PARAM_ADDR;

        const copy = Stream.fromSize(SceUtilitySavedataParam.struct.length);
        copy.writeBytes(pointer.clone().readBytes(size));
        copy.position = 0;
        const params = SceUtilitySavedataParam.struct.read(copy);
        if ([params.gameName, params.saveName, params.fileName].some(name => /[\\/:]/.test(name) || name === '.' || name === '..')) {
            return SceKernelErrors.ERROR_UTILITY_INVALID_PARAM_SIZE;
        }

        const dialog: SavedataDialog = {params, pointer, status: DialogStepEnum.INIT, updating: false};
        this.savedata = dialog;
        this.context.threadManager.clock.schedule(100000, () => {
            if (this.savedata === dialog) dialog.status = DialogStepEnum.PROCESSING;
        });
        return 0;
    }

    @nativeFunction(0xD4B95FFB, 150)
    @U32 sceUtilitySavedataUpdate(@I32 _animationSpeed: number, @THREAD thread: Thread) {
        const dialog = this.savedata;
        if (!dialog || dialog.status !== DialogStepEnum.PROCESSING || dialog.updating) {
            return SceKernelErrors.ERROR_UTILITY_INVALID_STATUS;
        }
        if (thread.state.insideInterrupt) return SceKernelErrors.ERROR_KERNEL_CANNOT_BE_CALLED_FROM_INTERRUPT;
        if (!thread.state.IC || !thread.manager.dispatchEnabled) return SceKernelErrors.ERROR_KERNEL_WAIT_CAN_NOT_WAIT;

        dialog.updating = true;
        return this.finishSavedataUpdate(dialog);
    }

    private async finishSavedataUpdate(dialog: SavedataDialog) {
        const result = await this.runSavedata(dialog.params);
        const resultOffset = PspUtilityDialogCommon.struct.offsetOfField('result');
        dialog.pointer.sliceFrom(resultOffset).writeInt32(result);
        const dataSizeOffset = SceUtilitySavedataParam.struct.offsetOfField('dataSize');
        dialog.pointer.sliceFrom(dataSizeOffset).writeUInt32(dialog.params.dataSize);
        dialog.status = DialogStepEnum.SUCCESS;
        return 0;
    }

    private async runSavedata(params: SceUtilitySavedataParam) {
        const files = this.context.fileManager;
        const memory = this.context.memory;
        const directory = 'ms0:/PSP/SAVEDATA/' + params.gameName + params.saveName;
        const fileName = params.fileName || 'DATA.BIN';
        const filePath = directory + '/' + fileName;
        switch (params.mode) {
            case PspUtilitySavedataMode.Autoload:
            case PspUtilitySavedataMode.Load:
            case PspUtilitySavedataMode.ListLoad: {
                try {
                    const file = await files.openAsync(filePath, FileOpenFlags.Read, 0o777);
                    try {
                        const data = await file.entry.readAllAsync();
                        const size = Math.min(data.byteLength, params.dataBufSize);
                        if (size > 0) {
                            if (!memory.isValidAddress(params.dataBufPointer) || memory.availableAfterAddress(params.dataBufPointer) < size) {
                                return SceKernelErrors.ERROR_SAVEDATA_LOAD_BAD_PARAMS;
                            }
                            memory.writeBytes(params.dataBufPointer, data.byteLength === size ? data : data.slice(0, size));
                        }
                        params.dataSize = size;
                        return 0;
                    } finally {
                        file.close();
                    }
                } catch (error) {
                    return error instanceof VfsError && error.code === SceKernelErrors.ERROR_ERRNO_FILE_NOT_FOUND
                        ? SceKernelErrors.ERROR_SAVEDATA_LOAD_NO_DATA : SceKernelErrors.ERROR_SAVEDATA_LOAD_ACCESS_ERROR;
                }
            }
            case PspUtilitySavedataMode.Autosave:
            case PspUtilitySavedataMode.Save:
            case PspUtilitySavedataMode.MakeData:
            case PspUtilitySavedataMode.ListSave: {
                const size = params.dataSize;
                if (fileName.toUpperCase() === 'PARAM.SFO' || size > params.dataBufSize || (size > 0 && (!memory.isValidAddress(params.dataBufPointer) ||
                    memory.availableAfterAddress(params.dataBufPointer) < size))) {
                    return SceKernelErrors.ERROR_SAVEDATA_SAVE_BAD_PARAMS;
                }
                const sfo = this.createSavedataSfo(params);
                try {
                    try {
                        await files.mkdirAsync(directory);
                    } catch (error) {
                        if (!(error instanceof VfsError) || error.code !== SceKernelErrors.ERROR_ERRNO_FILE_ALREADY_EXISTS) throw error;
                    }
                    const data = size === 0 ? new ArrayBuffer(0) : memory.readArrayBuffer(params.dataBufPointer, size);
                    await this.writeSaveFile(filePath, data);
                    await this.writeSaveFile(directory + '/PARAM.SFO', sfo);
                    return 0;
                } catch {
                    return SceKernelErrors.ERROR_SAVEDATA_SAVE_ACCESS_ERROR;
                }
            }
            case PspUtilitySavedataMode.Sizes:
                return this.writeSavedataSizes(params);
            default:
                return SceKernelErrors.ERROR_SAVEDATA_LOAD_BAD_PARAMS;
        }
    }

    private createSavedataSfo(params: SceUtilitySavedataParam) {
        return Psf.encode({
            CATEGORY: {value: 'MS', capacity: 4},
            PARENTAL_LEVEL: {value: params.sfoParam.parentalLevel},
            SAVEDATA_DETAIL: {value: params.sfoParam.detail, capacity: 1024},
            SAVEDATA_DIRECTORY: {value: params.gameName + params.saveName, capacity: 64},
            SAVEDATA_FILE_LIST: {value: new Uint8Array(99 * 32)},
            SAVEDATA_PARAMS: {value: new Uint8Array(128)},
            SAVEDATA_TITLE: {value: params.sfoParam.savedataTitle, capacity: 128},
            TITLE: {value: params.sfoParam.title, capacity: 128},
        });
    }

    private async writeSaveFile(path: string, data: ArrayBuffer) {
        const file = await this.context.fileManager.openAsync(path, FileOpenFlags.Create | FileOpenFlags.Write, 0o777);
        try { await file.entry.writeAllAsync(data); }
        finally { file.close(); }
    }

    private writeSavedataSizes(params: SceUtilitySavedataParam) {
        const memory = this.context.memory;
        const sectorSize = 1024;
        const freeKB = 32 * 1024;
        if (params.msFreeAddr) {
            if (!memory.isValidAddress(params.msFreeAddr) || memory.availableAfterAddress(params.msFreeAddr) < SizeFreeInfo.struct.length) {
                return SceKernelErrors.ERROR_SAVEDATA_SIZES_BAD_PARAMS;
            }
            const free = new SizeFreeInfo();
            free.sectorSize = sectorSize;
            free.freeSectors = freeKB * 1024 / sectorSize;
            free.freeKb = freeKB;
            free.freeKbString = freeKB + 'KB';
            SizeFreeInfo.struct.write(memory.getPointerStream(params.msFreeAddr)!, free);
        }
        if (params.utilityDataAddr) {
            if (!memory.isValidAddress(params.utilityDataAddr) ||
                memory.availableAfterAddress(params.utilityDataAddr) < SizeRequiredSpaceInfo.struct.length) {
                return SceKernelErrors.ERROR_SAVEDATA_SIZES_BAD_PARAMS;
            }
            const bytes = params.dataSize + params.icon0FileData.size + params.icon1FileData.size +
                params.pic1FileData.size + params.snd0FileData.size;
            const required = new SizeRequiredSpaceInfo();
            required.requiredSpaceSectors = MathUtils.requiredBlocks(bytes, sectorSize);
            required.requiredSpaceKb = MathUtils.requiredBlocks(bytes, 1024);
            required.requiredSpace32KB = MathUtils.requiredBlocks(bytes, 32 * 1024);
            required.requiredSpaceString = required.requiredSpaceKb + 'KB';
            required.requiredSpace32KBString = required.requiredSpace32KB + 'KB';
            SizeRequiredSpaceInfo.struct.write(memory.getPointerStream(params.utilityDataAddr)!, required);
        }
        return 0;
    }

    @nativeFunction(0x9790B33C, 150)
    @U32 sceUtilitySavedataShutdownStart() {
        const dialog = this.savedata;
        if (!dialog || dialog.status !== DialogStepEnum.SUCCESS) return SceKernelErrors.ERROR_UTILITY_INVALID_STATUS;
        dialog.status = DialogStepEnum.SHUTDOWN;
        this.context.threadManager.clock.schedule(2000, () => {
            if (this.savedata === dialog) this.savedata = undefined;
        });
        return 0;
    }

    @nativeFunction(0x8874DBE0, 150)
    @U32 sceUtilitySavedataGetStatus() {
        return this.savedata?.status ?? DialogStepEnum.NONE;
    }

	@nativeFunction(0x2AD8E239, 150)
    @U32 async sceUtilityMsgDialogInitStart(@PTR paramsPtr: Stream) {
		// @TODO: should not stop
		let params = PspUtilityMsgDialogParams.struct.createProxy(paramsPtr);
		console.warn('sceUtilityMsgDialogInitStart:', params.message);
        await EmulatorUI.openMessageAsync(params.message)
        params.buttonPressed = PspUtilityMsgDialogPressed.PSP_UTILITY_MSGDIALOG_RESULT_YES;
        this.currentStep = DialogStepEnum.SUCCESS;
        return 0;
	}

	@nativeFunction(0x9A1C91D7, 150)
    @U32 sceUtilityMsgDialogGetStatus() {
		try {
			return this.currentStep;
		} finally {
			if (this.currentStep == DialogStepEnum.SHUTDOWN) this.currentStep = DialogStepEnum.NONE;
		}
	}

	@nativeFunction(0x9A1C91D7, 150)
    @U32 sceUtilityMsgDialogUpdate(@I32 value: number) {
	}

	@nativeFunction(0x1579A159, 150)
    @U32 sceUtilityLoadNetModule() {
		console.warn('Not implemented sceUtilityLoadNetModule');
		return 0;
	}

	private getSystemParamInt(id: PSP_SYSTEMPARAM_ID) {
		const config = this.context.config;
		switch (id) {
			case PSP_SYSTEMPARAM_ID.INT_ADHOC_CHANNEL: return config.adhocChannel;
			case PSP_SYSTEMPARAM_ID.INT_WLAN_POWERSAVE: return Number(config.wlanPowerSave);
			case PSP_SYSTEMPARAM_ID.INT_DATE_FORMAT: return config.dateFormat;
			case PSP_SYSTEMPARAM_ID.INT_TIME_FORMAT: return Number(config.use12HourClock);
			case PSP_SYSTEMPARAM_ID.INT_TIMEZONE: return config.timezoneMinutes;
			case PSP_SYSTEMPARAM_ID.INT_DAYLIGHTSAVINGS: return Number(config.daylightSavingTime);
			case PSP_SYSTEMPARAM_ID.INT_LANGUAGE: return config.language;
			case PSP_SYSTEMPARAM_ID.INT_BUTTON_PREFERENCE: return config.buttonPreference;
			case PSP_SYSTEMPARAM_ID.INT_LOCK_PARENTAL_LEVEL: return config.parentalLevel;
		}
	}

	@nativeFunction(0xA5DA2406, 150)
	@U32 sceUtilityGetSystemParamInt(@I32 id: PSP_SYSTEMPARAM_ID, @PTR valuePtr: Stream | null) {
		const value = this.getSystemParamInt(id);
		if (value === undefined) return SceKernelErrors.ERROR_UTILITY_INVALID_SYSTEM_PARAM_ID;
		if (!valuePtr || valuePtr.available < 4) return SceKernelErrors.ERROR_INVALID_POINTER;
		valuePtr.writeInt32(value);
		return 0;
	}

	@nativeFunction(0x34B78343, 150)
	@U32 sceUtilityGetSystemParamString(@I32 id: PSP_SYSTEMPARAM_ID, @PTR strPtr: Stream | null, @I32 length: number) {
		if (id !== PSP_SYSTEMPARAM_ID.STRING_NICKNAME) return SceKernelErrors.ERROR_UTILITY_INVALID_SYSTEM_PARAM_ID;
		const nickname = new TextEncoder().encode(this.context.config.nickname);
		if (length <= nickname.length) return SceKernelErrors.ERROR_UTILITY_STRING_TOO_LONG;
		if (!strPtr || strPtr.available < length) return SceKernelErrors.ERROR_INVALID_POINTER;
		strPtr.writeBytes(nickname);
		strPtr.writeUInt8(0);
		return 0;
	}

	@nativeFunction(0xC629AF26, 150)
	@U32 sceUtilityLoadAvModule(@U32 id: number, @THREAD thread: Thread) {
		if (id > 7) return SceKernelErrors.ERROR_AV_MODULE_BAD_ID;
		return this.finishModuleChange(thread, 25000, this.loadModule(PspModule.PSP_MODULE_AV_AVCODEC + id, true));
	}

	@nativeFunction(0xF7D8D092, 150)
	@U32 sceUtilityUnloadAvModule(@U32 id: number, @THREAD thread: Thread) {
		if (id > 7) return SceKernelErrors.ERROR_AV_MODULE_BAD_ID;
		return this.finishModuleChange(thread, 800, this.unloadModule(PspModule.PSP_MODULE_AV_AVCODEC + id, true));
	}
}

enum PSP_SYSTEMPARAM_ID {
	STRING_NICKNAME = 1,
	INT_ADHOC_CHANNEL = 2,
	INT_WLAN_POWERSAVE = 3,
	INT_DATE_FORMAT = 4,
	INT_TIME_FORMAT = 5,
	INT_TIMEZONE = 6,
	INT_DAYLIGHTSAVINGS = 7,
	INT_LANGUAGE = 8,
	INT_BUTTON_PREFERENCE = 9,
	INT_LOCK_PARENTAL_LEVEL = 10,
}

enum DialogStepEnum {
	NONE = 0,
	INIT = 1,
	PROCESSING = 2,
	SUCCESS = 3,
	SHUTDOWN = 4,
}

interface SavedataDialog {
    params: SceUtilitySavedataParam;
    pointer: Stream;
    status: DialogStepEnum;
    updating: boolean;
}

enum PspModule {
	PSP_MODULE_NET_COMMON = 0x0100,
	PSP_MODULE_NET_ADHOC = 0x0101,
	PSP_MODULE_NET_INET = 0x0102,
	PSP_MODULE_NET_PARSEURI = 0x0103,
	PSP_MODULE_NET_PARSEHTTP = 0x0104,
	PSP_MODULE_NET_HTTP = 0x0105,
	PSP_MODULE_NET_SSL = 0x0106,
	PSP_MODULE_NET_0107 = 0x0107,
	PSP_MODULE_NET_HTTPSTORAGE = 0x0108,

	// USB Modules
	PSP_MODULE_USB_PSPCM = 0x0200,
	PSP_MODULE_USB_MIC = 0x0201,
	PSP_MODULE_USB_CAM = 0x0202,
	PSP_MODULE_USB_GPS = 0x0203,
	PSP_MODULE_USB_02FF = 0x02ff,

	// Audio/video Modules
	PSP_MODULE_AV_AVCODEC = 0x0300,
	PSP_MODULE_AV_SASCORE = 0x0301,
	PSP_MODULE_AV_ATRAC3PLUS = 0x0302,
	PSP_MODULE_AV_MPEGBASE = 0x0303,
	PSP_MODULE_AV_MP3 = 0x0304,
	PSP_MODULE_AV_VAUDIO = 0x0305,
	PSP_MODULE_AV_AAC = 0x0306,
	PSP_MODULE_AV_G729 = 0x0307,
	PSP_MODULE_AV_MP4 = 0x0308,
	PSP_MODULE_AV_03FE = 0x03fe,
	PSP_MODULE_AV_MECORE = 0x03ff,

	// NP
	PSP_MODULE_NP_COMMON = 0x0400,
	PSP_MODULE_NP_SERVICE = 0x0401,
	PSP_MODULE_NP_MATCHING2 = 0x0402,
	PSP_MODULE_NP_0403 = 0x0403,

	PSP_MODULE_NP_DRM = 0x0500,

	// IrDA
	PSP_MODULE_IRDA = 0x0600,
	PSP_MODULE_0601 = 0x0601,
}

const moduleDependencies: Partial<Record<PspModule, PspModule[]>> = {
	[PspModule.PSP_MODULE_NET_HTTP]: [PspModule.PSP_MODULE_NET_INET, PspModule.PSP_MODULE_NET_PARSEURI, PspModule.PSP_MODULE_NET_PARSEHTTP],
	[PspModule.PSP_MODULE_NET_SSL]: [PspModule.PSP_MODULE_NET_INET],
	[PspModule.PSP_MODULE_NET_HTTPSTORAGE]: [
		PspModule.PSP_MODULE_NET_COMMON, PspModule.PSP_MODULE_NET_INET, PspModule.PSP_MODULE_NET_PARSEURI,
		PspModule.PSP_MODULE_NET_PARSEHTTP, PspModule.PSP_MODULE_NET_HTTP,
	],
	[PspModule.PSP_MODULE_AV_ATRAC3PLUS]: [PspModule.PSP_MODULE_AV_AVCODEC],
	[PspModule.PSP_MODULE_AV_MPEGBASE]: [PspModule.PSP_MODULE_AV_AVCODEC],
	[PspModule.PSP_MODULE_AV_MP4]: [PspModule.PSP_MODULE_AV_AVCODEC],
};

enum PspUtilityMsgDialogMode {
	PSP_UTILITY_MSGDIALOG_MODE_ERROR = 0, // Error message
	PSP_UTILITY_MSGDIALOG_MODE_TEXT = 1, // String message
}

enum PspUtilityMsgDialogOption {
	PSP_UTILITY_MSGDIALOG_OPTION_ERROR = 0x00000000, // Error message (why two flags?)
	PSP_UTILITY_MSGDIALOG_OPTION_TEXT = 0x00000001, // Text message (why two flags?)
	PSP_UTILITY_MSGDIALOG_OPTION_YESNO_BUTTONS = 0x00000010, // Yes/No buttons instead of 'Cancel'
	PSP_UTILITY_MSGDIALOG_OPTION_DEFAULT_NO = 0x00000100, // Default position 'No', if not set will default to 'Yes'
}

enum PspUtilityMsgDialogPressed {
	PSP_UTILITY_MSGDIALOG_RESULT_UNKNOWN1 = 0,
	PSP_UTILITY_MSGDIALOG_RESULT_YES = 1,
	PSP_UTILITY_MSGDIALOG_RESULT_NO = 2,
	PSP_UTILITY_MSGDIALOG_RESULT_BACK = 3,
}

class PspUtilityDialogCommon extends Struct {
	@StructInt32 size = 0; // 0000 - Size of the structure
	@StructInt32 language = PspLanguages.SPANISH; // 0004 - Language
	@StructInt32 buttonSwap = 0; // 0008 - Set to 1 for X/O button swap
	@StructInt32 graphicsThread = 0; // 000C - Graphics thread priority
	@StructInt32 accessThread = 0; // 0010 - Access/fileio thread priority (SceJobThread)
	@StructInt32 fontThread = 0; // 0014 - Font thread priority (ScePafThread)
	@StructInt32 soundThread = 0; // 0018 - Sound thread priority
	@StructInt32 result = SceKernelErrors.ERROR_OK; // 001C - Result
	@StructStructArray<number>(Int32, 4) reserved = [0, 0, 0, 0]; // 0020 - Set to 0
}

enum PspUtilitySavedataMode {
	Autoload = 0, // PSP_UTILITY_SAVEDATA_AUTOLOAD = 0
	Autosave = 1, // PSP_UTILITY_SAVEDATA_AUTOSAVE = 1
	Load = 2, // PSP_UTILITY_SAVEDATA_LOAD = 2
	Save = 3, // PSP_UTILITY_SAVEDATA_SAVE = 3
	ListLoad = 4, // PSP_UTILITY_SAVEDATA_LISTLOAD = 4
	ListSave = 5, // PSP_UTILITY_SAVEDATA_LISTSAVE = 5 
	ListDelete = 6, // PSP_UTILITY_SAVEDATA_LISTDELETE = 6
	Delete = 7, // PSP_UTILITY_SAVEDATA_DELETE = 7
	Sizes = 8, // PSP_UTILITY_SAVEDATA_SIZES = 8
	AutoDelete = 9, // PSP_UTILITY_SAVEDATA_AUTODELETE = 9
	SingleDelete = 10, // PSP_UTILITY_SAVEDATA_SINGLEDELETE = 10 = 0x0A
	List = 11, // PSP_UTILITY_SAVEDATA_LIST = 11 = 0x0B
	Files = 12, // PSP_UTILITY_SAVEDATA_FILES = 12 = 0x0C
	MakeDataSecure = 13, // PSP_UTILITY_SAVEDATA_MAKEDATASECURE = 13 = 0x0D
	MakeData = 14, // PSP_UTILITY_SAVEDATA_MAKEDATA = 14 = 0x0E
	ReadSecure = 15, // PSP_UTILITY_SAVEDATA_READSECURE = 15 = 0x0F
	Read = 16, // PSP_UTILITY_SAVEDATA_READ = 16 = 0x10
	WriteSecure = 17, // PSP_UTILITY_SAVEDATA_WRITESECURE = 17 = 0x11
	Write = 18, // PSP_UTILITY_SAVEDATA_WRITE = 18 = 0x12
	EraseSecure = 19, // PSP_UTILITY_SAVEDATA_ERASESECURE = 19 = 0x13
	Erase = 20, // PSP_UTILITY_SAVEDATA_ERASE = 20 = 0x14
	DeleteData = 21, // PSP_UTILITY_SAVEDATA_DELETEDATA = 21 = 0x15
	GetSize = 22, // PSP_UTILITY_SAVEDATA_GETSIZE = 22 = 0x16
}

enum PspUtilitySavedataFocus {
	PSP_UTILITY_SAVEDATA_FOCUS_UNKNOWN = 0, // 
	PSP_UTILITY_SAVEDATA_FOCUS_FIRSTLIST = 1, // First in list
	PSP_UTILITY_SAVEDATA_FOCUS_LASTLIST = 2, // Last in list
	PSP_UTILITY_SAVEDATA_FOCUS_LATEST = 3, // Most recent date
	PSP_UTILITY_SAVEDATA_FOCUS_OLDEST = 4, // Oldest date
	PSP_UTILITY_SAVEDATA_FOCUS_UNKNOWN2 = 5, //
	PSP_UTILITY_SAVEDATA_FOCUS_UNKNOWN3 = 6, //
	PSP_UTILITY_SAVEDATA_FOCUS_FIRSTEMPTY = 7, // First empty slot
	PSP_UTILITY_SAVEDATA_FOCUS_LASTEMPTY = 8, // Last empty slot
}

class PspUtilitySavedataFileData extends Struct {
	@StructInt32 bufferPointer = 0; // 0000 -
    @StructInt32 bufferSize = 0; // 0004 -
    @StructInt32 size = 0; // 0008 - why are there two sizes?
    @StructInt32 unknown = 0; // 000C -

	get used() {
		if (this.bufferPointer == 0) return false;
		//if (BufferSize == 0) return false;
		if (this.size == 0) return false;
		return true;
	}
}

class PspUtilitySavedataSFOParam extends Struct {
	@StructStructUtf8Stringz(0x80) title = ''; // 0000 -
	@StructStructUtf8Stringz(0x80) savedataTitle = ''; // 0080 -
	@StructStructUtf8Stringz(0x400) detail = ''; // 0100 -
	@StructUInt8 parentalLevel = 0; // 0500 -
	@StructStructArray(UInt8, 3) unknown = [0, 0, 0]; // 0501 -
}

class SceUtilitySavedataParam extends Struct {
	@StructMember(PspUtilityDialogCommon.struct) base = new PspUtilityDialogCommon(); // 0000 - PspUtilityDialogCommon
	@StructInt32 mode = <PspUtilitySavedataMode>0; // 0030 -
	@StructInt32 unknown1 = 0; // 0034 -
	@StructInt32 overwrite = 0; // 0038 -
	@StructStructStringz(16) gameName = ''; // 003C - GameName: name used from the game for saves, equal for all saves
	@StructStructStringz(20) saveName = ''; // 004C - SaveName: name of the particular save, normally a number
	@StructUInt32 saveNameListPointer = 0; // 0060 - SaveNameList: used by multiple modes (char[20])
	@StructStructStringz(16) fileName = ''; // 0064 - FileName: Name of the data file of the game for example DATA.BIN
	@StructUInt32 dataBufPointer = 0; // 0074 - Pointer to a buffer that will contain data file unencrypted data
	@StructUInt32 dataBufSize = 0; // 0078 - Size of allocated space to dataBuf
	@StructUInt32 dataSize = 0; // 007C -
	@StructMember(PspUtilitySavedataSFOParam.struct) sfoParam = new PspUtilitySavedataSFOParam(); // 0080 - (504?)
	@StructMember(PspUtilitySavedataFileData.struct) icon0FileData = new PspUtilitySavedataFileData(); // 0584 - (16)
	@StructMember(PspUtilitySavedataFileData.struct) icon1FileData = new PspUtilitySavedataFileData(); // 0594 - (16)
	@StructMember(PspUtilitySavedataFileData.struct) pic1FileData = new PspUtilitySavedataFileData(); // 05A4 - (16)
	@StructMember(PspUtilitySavedataFileData.struct) snd0FileData = new PspUtilitySavedataFileData(); // 05B4 - (16)
	@StructUInt32 newDataPointer = 0; // 05C4 -Pointer to an PspUtilitySavedataListSaveNewData structure (PspUtilitySavedataListSaveNewData *)
	@StructUInt32 focus = PspUtilitySavedataFocus.PSP_UTILITY_SAVEDATA_FOCUS_UNKNOWN; // 05C8 -Initial focus for lists
	@StructUInt32 abortStatus = 0; // 05CC -
	@StructUInt32 msFreeAddr = 0; // 05D0 -
	@StructUInt32 msDataAddr = 0; // 05D4 -
	@StructUInt32 utilityDataAddr = 0; // 05D8 -
    @StructStructArray(UInt8, 16) key = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]; // 05E0 - Key: Encrypt/decrypt key for save with firmware >= 2.00
	@StructUInt32 secureVersion = 0; // 05F0 -
	@StructUInt32 multiStatus = 0; // 05F4 -
	@StructUInt32 idListAddr = 0; // 05F8 -
	@StructUInt32 fileListAddr = 0; // 05FC -
	@StructUInt32 sizeAddr = 0; // 0600 -
	@StructStructArray(UInt8, 20 - 5) unknown3 = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]; // 0604 -unknown3: ?

}

class SizeFreeInfo extends Struct {
	@StructUInt32 sectorSize: number = 0
    @StructUInt32 freeSectors: number = 0
    @StructUInt32 freeKb: number = 0
    @StructStructStringz(8) freeKbString: string = ''
}

class SizeRequiredSpaceInfo extends Struct {
	@StructUInt32 requiredSpaceSectors: number = 0
	@StructUInt32 requiredSpaceKb: number = 0
	@StructStructStringz(8) requiredSpaceString: string = '' // 8
	@StructUInt32 requiredSpace32KB: number = 0
	@StructStructStringz(8) requiredSpace32KBString: string = '' // 8
}

class PspUtilityMsgDialogParams extends Struct {
	// @ts-ignore
    @StructMember(PspUtilityDialogCommon.struct) base: PspUtilityDialogCommon;
	@StructInt32 unknown: number = 0 // uint
	@StructInt32 mnode: PspUtilityMsgDialogMode = PspUtilityMsgDialogMode.PSP_UTILITY_MSGDIALOG_MODE_ERROR // uint
	@StructInt32 errorValue: number = 0 // uint
	@StructStructUtf8Stringz(512) message: string = '' // byte[512]
	@StructInt32 options: PspUtilityMsgDialogOption = PspUtilityMsgDialogOption.PSP_UTILITY_MSGDIALOG_OPTION_ERROR
	@StructInt32 buttonPressed: PspUtilityMsgDialogPressed = PspUtilityMsgDialogPressed.PSP_UTILITY_MSGDIALOG_RESULT_UNKNOWN1
}
