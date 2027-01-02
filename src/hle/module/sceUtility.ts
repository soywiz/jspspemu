import { SceKernelErrors } from '../SceKernelErrors';

import {AcceptCallbacks, mac2string} from "../../global/utils";
import {MemoryAsyncStream, Stream} from "../../global/stream";
import {
    Int32,
    Struct,
    StructInt32, StructInt64, StructMember,
    StructStructArray, StructStructStringz, StructStructUtf8Stringz, StructUInt32, StructUInt8,
    UInt8
} from "../../global/struct";
import {decryptSavedata, encryptSavedata, SavedataCryptMode, signSavedataSfo} from "../../core/kirk/savedata_crypto";
import {PspCtrlButtons} from "../../core/controller";
import {Memory} from "../../core/memory";
import {EmulatorContext, SavedataPicker, SavedataPreview, SystemMessageResult, type ScreenshotPreviewResponse,
    type SystemProgressRow} from "../../emu/context";
import {gameSharingMaxBytes, sendSharedGame, sharedGameExtension} from "../../emu/game_sharing";
import {readGameInfo} from "../../format/game_info";
import {Psf} from "../../format/psf";
import {copyWlanProfile, memoryStickClusterBytes, normalizeProxyHostname, wlanAuthCredentialSize, wlanAuthOptionMax,
    wlanProxyCredentialSize, type WlanAuthCredential, type WlanAuthOption, type WlanIpv4Settings, type WlanProfile} from "../config";
import {formatIPv4} from "../manager/inet_lan";
import {MemoryPartition, OutOfMemoryError} from "../manager/memory";
import {NetManager} from "../manager/net";
import {PspThreadAttributes, Thread} from "../manager/thread";
import {applyWlanProfileEdit, type WlanProfileEdit} from "../manager/wlan_profile_store";
import {I32, nativeFunction, PTR, STRING, THREAD, U32} from "../utils";
import {FileOpenFlags, VfsDirectoryFile, VfsFileReplacement} from "../vfs/vfs";
import {FileNotFoundError, VfsError} from "../vfs/errors";
import {ButtonPreference, PspLanguages, ScePspDateTime} from "../structs";
import {registerStateCallback, registerStateTypes} from "../../global/state_callback";
import {normalizeOskText} from "../osk";
import {GameDataInstall, validGameInstallName} from "./gameDataInstall";
import {ModuleMgrForUser} from "./ModuleMgrForUser";
import {sceNetAdhocctl} from "./sceNetAdhocctl";
import {ApctlAddressField, apctlAddressLength, sceNetApctl} from "./sceNetApctl";
import {parseIPv4} from "./sceNetInet";
import {sceReg} from "./sceReg";
import {sceUsb} from "./sceUsbCam";
import {listScreenshots, readScreenshot, readScreenshotPreview, screenshotTitleId, writeScreenshot} from "./utilityScreenshot";

const savedataPath = 'ms0:/PSP/SAVEDATA/';
const savedataMedia = [
    ['icon0FileData', 'ICON0.PNG'],
    ['icon1FileData', 'ICON1.PMF'],
    ['pic1FileData', 'PIC1.PNG'],
    ['snd0FileData', 'SND0.AT3'],
] as const;
const savedataSystemFiles = new Set(['PARAM.SFO', ...savedataMedia.map(([, name]) => name)]);
const npSigninSize = 0x40;
const npSigninInitDelay = 200000;
const npSigninCancelWindow = 1000000;
const npSigninCloseDelay = 501000;
const npAuthServiceDown = 0x80550401;
const psnRequestSize = 0x54;
const storeCheckoutRequestSize = 0x50;
const installedTitleRequestSize = 0x64;
const gameSharingRequestSize = 0x64;
const legacyGameSharingRequestSize = 0x54;

const moduleLoadErrors = {
	general: {
		badId: SceKernelErrors.ERROR_MODULE_BAD_ID,
		loaded: SceKernelErrors.ERROR_MODULE_ALREADY_LOADED,
		unloaded: SceKernelErrors.ERROR_MODULE_NOT_LOADED,
	},
	av: {
		badId: SceKernelErrors.ERROR_AV_MODULE_BAD_ID,
		loaded: SceKernelErrors.ERROR_AV_MODULE_ALREADY_LOADED,
		unloaded: SceKernelErrors.ERROR_AV_MODULE_NOT_LOADED,
	},
	net: {
		badId: SceKernelErrors.ERROR_NET_MODULE_BAD_ID,
		loaded: SceKernelErrors.ERROR_NET_MODULE_ALREADY_LOADED,
		unloaded: SceKernelErrors.ERROR_NET_MODULE_NOT_LOADED,
	},
};

export class sceUtility {
    private static readonly pendingMessages = new WeakMap<MessageDialog, AbortController>();
    private static readonly pendingOnlineDialogs = new WeakSet<OnlineDialog>();
    private static readonly pendingHtmlViewers = new WeakSet<HtmlViewerDialog>();
    // Keep host requests outside snapshots. A restored dialog opens again on its next update.
    private static readonly pendingPickers = new WeakSet<SavedataDialog>();
    private static readonly pendingKeyboards = new WeakSet<OskDialog>();
    private static readonly pendingScreenshots = new WeakSet<ScreenshotDialog>();
    private static readonly pendingNetconfUpdates = new WeakMap<NetconfDialog, Promise<number>>();
    private static readonly pendingInstalledTitle = new WeakSet<InstalledTitleDialog>();
    private static readonly pendingGameSharing = new WeakMap<EmulatorContext, AbortController>();

    static cancelGameSharing(context: EmulatorContext) {
        const request = this.pendingGameSharing.get(context);
        this.pendingGameSharing.delete(context);
        request?.abort();
    }

    private static readonly beginGameSharingUpload = registerStateCallback('utility.beginGameSharingUpload', (
        {utility, dialog, thread, upload, output}: GameSharingUploadCall,
    ) => {
        const {memory, moduleManager} = utility.context;
        const id = moduleManager.findGuestModuleIdBySegment(upload.entry);
        const gp = id === undefined ? thread.state.GP : moduleManager.getGuestModule(id)!.moduleInfo.gp;
        memory.sw(output, 0);
        memory.sw(output + 4, 0);
        thread.beginCallback(upload.entry, [upload.argument, output, output + 4],
            sceUtility.completeGameSharingUpload({utility, dialog, thread, upload, output}));
        thread.state.SP = output - 16;
        thread.state.GP = gp;
    });

    private static readonly completeGameSharingUpload = registerStateCallback('utility.completeGameSharingUpload', (
        {utility, dialog, thread, upload, output}: GameSharingUploadCall, result: number,
    ) => {
        upload.pending = undefined;
        thread.state.V0 = 0;
        if (utility.gameSharing !== dialog || dialog.status !== DialogStepEnum.PROCESSING) return;
        if (result !== 0) {
            utility.finishGameSharing(dialog, result);
            return;
        }
        const {memory} = utility.context;
        const address = memory.lwu(output), size = memory.lwu(output + 4);
        if (size === 0) {
            if (!upload.buffer || upload.written < 4) {
                utility.finishGameSharing(dialog, SceKernelErrors.ERROR_UTILITY_INVALID_PARAM_ADDR);
                return;
            }
            dialog.program = upload.buffer.slice(0, upload.written);
            dialog.upload = undefined;
            return;
        }
        const end = upload.written + size;
        if (end > gameSharingMaxBytes || !memory.isValidRange(address, size)) {
            utility.finishGameSharing(dialog, SceKernelErrors.ERROR_UTILITY_INVALID_PARAM_ADDR);
            return;
        }
        if (!upload.buffer || upload.buffer.length < end) {
            const capacity = Math.min(gameSharingMaxBytes, Math.max(end, (upload.buffer?.length ?? 0) * 2));
            const buffer = new Uint8Array(capacity);
            if (upload.buffer) buffer.set(upload.buffer.subarray(0, upload.written));
            upload.buffer = buffer;
        }
        // The guest can reuse its output buffer for the next chunk.
        upload.buffer.set(memory.getPointerU8Array(address, size), upload.written);
        upload.written = end;
    });
    private static readonly oskReady = registerStateCallback('utility.oskReady', (
        {utility, dialog}: {utility: sceUtility, dialog: OskDialog},
    ) => {
        if (utility.osk === dialog) dialog.status = DialogStepEnum.PROCESSING;
    });
    private static readonly oskEnded = registerStateCallback('utility.oskEnded', (
        {utility, dialog}: {utility: sceUtility, dialog: OskDialog},
    ) => {
        if (utility.osk === dialog) utility.osk = undefined;
    });
	private static readonly savedataReady = registerStateCallback('utility.savedataReady', (
		{utility, dialog}: {utility: sceUtility, dialog: SavedataDialog},
	) => {
		if (utility.savedata === dialog) dialog.status = DialogStepEnum.PROCESSING;
	});
	private static readonly savedataShutdown = registerStateCallback('utility.savedataShutdown', (
		work: {utility: sceUtility, dialog: SavedataDialog, worker: Thread, priorities: number[], finalPriority: number, phase: number},
	) => {
		const {utility, dialog, worker, priorities, finalPriority} = work;
		if (work.phase < priorities.length) {
			worker.priority = priorities[work.phase++];
			worker.runKernelWork(1000, 0);
			return;
		}
		if (work.phase === priorities.length) {
			// Equal-priority callers can observe SHUTDOWN before the final phase runs.
			work.phase++;
			worker.priority = finalPriority;
			return;
		}
		if (utility.savedata === dialog) utility.savedata = undefined;
		worker.stop('savedata shutdown completed');
		worker.delete();
	});
	private static readonly messageReady = registerStateCallback('utility.messageReady', (
		{utility, dialog}: {utility: sceUtility, dialog: MessageDialog},
	) => {
		if (utility.message === dialog) dialog.status = DialogStepEnum.PROCESSING;
	});
	private static readonly prepareMessage = registerStateCallback('utility.prepareMessage', (
		{caller, finish}: {caller: Thread, finish: () => void},
	) => {
		const manager = caller.manager;
		const current = manager.current;
		if (current && current !== caller && current.running && !current.suspended) manager.clock.schedule(90000, finish);
		else finish();
	});
	private static readonly messageEnded = registerStateCallback('utility.messageEnded', (
		{utility, dialog}: {utility: sceUtility, dialog: MessageDialog},
	) => {
		if (utility.message === dialog) utility.message = undefined;
	});
	private static readonly messageShutdown = registerStateCallback('utility.messageShutdown', (
		work: {worker: Thread, deadline: number, finish: () => void, started: boolean},
	) => {
		const {worker, deadline, finish} = work;
		if (!work.started) {
			work.started = true;
			worker.runKernelWork(6500, 0, false);
			return;
		}
		const clock = worker.manager.clock;
		clock.schedule(Math.max(0, deadline - clock.microseconds), finish);
		worker.stop('message dialog shutdown completed');
		worker.delete();
	});

	constructor(private context: EmulatorContext) { }

	private dialogType?: DialogType;
    private osk?: OskDialog;
	private message?: MessageDialog;
	private savedata?: SavedataDialog;
    private gameInstall?: GameDataInstall;
    private installedTitle?: InstalledTitleDialog;
    private netconf?: NetconfDialog;
    private screenshot?: ScreenshotDialog;
    private npSignin?: NpSigninDialog;
    private onlineDialog?: OnlineDialog;
    private gameSharing?: GameSharingDialog;
    private htmlViewer?: HtmlViewerDialog;
    private htmlViewerStarted = false;
	private readonly loadedModules = new Set<PspModule>();
	private readonly loadedUsbModules = new Set<number>();
	// Older save states stored the latest selection here.
	private latestNetParamId?: number;

	get legacyNetworkLatestId() { return this.latestNetParamId; }

	get loadedUsbDrivers() {
		const drivers: string[] = [];
		for (const {id, legacyId, names} of usbDriverModules) {
			if (this.loadedModules.has(id) || this.loadedUsbModules.has(legacyId)) drivers.push(...names);
		}
		return drivers;
	}

	private updateUsbDriverRegistry(id: number, legacy = false) {
		if (usbDriverModules.some(module => id === (legacy ? module.legacyId : module.id))) {
			this.context.moduleManager.getByName('sceUsb').getInstance(sceUsb)!.refreshStoppedDrivers();
		}
	}

	private get registry() { return this.context.moduleManager.getByName('sceReg').getInstance(sceReg)!; }

	private get apctl() { return this.context.moduleManager.getByName('sceNetApctl').getInstance(sceNetApctl)!; }

	@nativeFunction(0x2A2B3DE0, 150)
	@U32 sceUtilityLoadModule(@I32 module: PspModule, @THREAD thread: Thread) {
		const result = this.loadModule(module, 'general');
		return this.delayUtilityCall(thread, module === PspModule.PSP_MODULE_AV_MECORE ? 130 : 25000, result);
	}

	@nativeFunction(0xE49BFE92, 150)
	@U32 sceUtilityUnloadModule(@I32 module: PspModule, @THREAD thread: Thread) {
		const result = this.unloadModule(module, 'general');
		return this.delayUtilityCall(thread, module === PspModule.PSP_MODULE_AV_MECORE ? 110 : 400, result);
	}

	private loadModule(module: PspModule, kind: keyof typeof moduleLoadErrors) {
		if (PspModule[module] === undefined) return moduleLoadErrors[kind].badId;
		if (this.loadedModules.has(module)) return moduleLoadErrors[kind].loaded;
		if (moduleDependencies[module]?.some(dependency => !this.loadedModules.has(dependency))) {
			return SceKernelErrors.ERROR_KERNEL_LIBRARY_NOT_FOUND;
		}
		this.loadedModules.add(module);
		this.updateUsbDriverRegistry(module);
		return 0;
	}

	private unloadModule(module: PspModule, kind: keyof typeof moduleLoadErrors) {
		if (PspModule[module] === undefined) return moduleLoadErrors[kind].badId;
		if (!this.loadedModules.delete(module)) return moduleLoadErrors[kind].unloaded;
		this.updateUsbDriverRegistry(module);
		if (module === PspModule.PSP_MODULE_AV_AVCODEC) {
			this.context.jpeg?.reset();
			this.context.audiocodec?.reset();
		}
		if (module === PspModule.PSP_MODULE_AV_ATRAC3PLUS) this.context.audiocodec?.releaseAtracWorkspace();
		if (module === PspModule.PSP_MODULE_AV_AAC) this.context.aac?.sceAacTermResource();
		return 0;
	}

	private delayUtilityCall(thread: Thread, microseconds: number, result: number) {
		if (thread.state.insideInterrupt || !thread.state.IC || !thread.manager.dispatchEnabled) return result;
		return thread.delay(microseconds, AcceptCallbacks.NO, result);
	}

    private validateDialogRequest(pointer: Stream | null, validSizes: readonly number[], independent = false) {
        if (!independent && this.dialogBusy) return SceKernelErrors.ERROR_UTILITY_INVALID_STATUS;
        if (!pointer || pointer.available < 4) return SceKernelErrors.ERROR_UTILITY_INVALID_PARAM_ADDR;
        const size = pointer.clone().readUInt32();
        if (!validSizes.includes(size)) return SceKernelErrors.ERROR_UTILITY_INVALID_PARAM_SIZE;
        if (size > pointer.available) return SceKernelErrors.ERROR_UTILITY_INVALID_PARAM_ADDR;
        return 0;
    }

    private get dialogBusy() {
        return this.message || this.savedata || this.osk || this.gameInstall?.active ||
            this.activeInstalledTitle() || this.activeNetconf() || this.activeScreenshot() || this.activeNpSignin() ||
            this.activeOnlineDialog() || this.activeGameSharing();
    }

    @nativeFunction(0x4DB1E739, 150)
    @U32 sceUtilityNetconfInitStart(@PTR pointer: Stream | null) {
        const error = this.validateDialogRequest(pointer, [0x38, 0x40, 0x44]);
        if (error || !pointer) return error;
        const args = pointer.sliceFrom(PspUtilityDialogCommon.struct.length);
        const action = args.readInt32() as NetconfAction;
        const dataAddress = args.readUInt32();
        let group = '';
        if (action === NetconfAction.ConnectAdhoc || action === NetconfAction.CreateAdhoc || action === NetconfAction.JoinAdhoc) {
            const data = this.context.memory.getPointerStream(dataAddress);
            if (!data || (dataAddress & 3) || data.available < 12) return SceKernelErrors.ERROR_UTILITY_INVALID_PARAM_ADDR;
            group = data.readString(8).split('\0', 1)[0];
            if (!/^[a-zA-Z0-9]{0,8}$/.test(group)) return SceKernelErrors.ERROR_NET_ADHOCCTL_INVALID_ARGUMENT;
        }
        const now = this.context.threadManager.clock.microseconds;
        this.dialogType = DialogType.Netconf;
        this.netconf = {pointer, group, action, status: DialogStepEnum.INIT, transition: now + 200000, expires: now + 15000000};
        return 0;
    }

    private activeNetconf() {
        const dialog = this.netconf;
        if (!dialog || this.context.threadManager.clock.microseconds < dialog.transition) return dialog;
        if (dialog.status === DialogStepEnum.INIT) dialog.status = DialogStepEnum.PROCESSING;
        if (dialog.status === DialogStepEnum.SHUTDOWN) this.netconf = undefined;
        return this.netconf;
    }

    @nativeFunction(0x6332AA39, 150)
    @U32 sceUtilityNetconfGetStatus() {
        if (this.dialogType !== DialogType.Netconf) return SceKernelErrors.ERROR_UTILITY_WRONG_TYPE;
        return this.activeNetconf()?.status ?? DialogStepEnum.NONE;
    }

    @nativeFunction(0xF88155F6, 150)
    @U32 sceUtilityNetconfShutdownStart() {
        if (this.dialogType !== DialogType.Netconf) return SceKernelErrors.ERROR_UTILITY_WRONG_TYPE;
        const dialog = this.activeNetconf();
        if (!dialog || dialog.status !== DialogStepEnum.SUCCESS) return SceKernelErrors.ERROR_UTILITY_INVALID_STATUS;
        dialog.status = DialogStepEnum.SHUTDOWN;
        dialog.transition = this.context.threadManager.clock.microseconds + 200000;
        return 0;
    }

    @nativeFunction(0x91E70E35, 150)
    @U32 sceUtilityNetconfUpdate(@I32 _animationSpeed: number) {
        if (this.dialogType !== DialogType.Netconf) return SceKernelErrors.ERROR_UTILITY_WRONG_TYPE;
        const dialog = this.activeNetconf();
        if (!dialog || dialog.status !== DialogStepEnum.PROCESSING) return SceKernelErrors.ERROR_UTILITY_INVALID_STATUS;
        const timedOut = this.context.threadManager.clock.microseconds >= dialog.expires;
        switch (dialog.action) {
            case NetconfAction.ConnectAccessPoint:
            case NetconfAction.ShowAccessPointStatus:
            case NetconfAction.ConnectLastAccessPoint:
                return this.updateNetconfInfrastructure(dialog, timedOut);
            case NetconfAction.ConnectAdhoc:
            case NetconfAction.CreateAdhoc:
            case NetconfAction.JoinAdhoc:
                return this.updateNetconfAdhoc(dialog, timedOut);
            default:
                return this.finishNetconf(dialog, 1);
        }
    }

    private updateNetconfInfrastructure(dialog: NetconfDialog, timedOut: boolean) {
        const pending = sceUtility.pendingNetconfUpdates.get(dialog);
        if (pending) return pending;
        const result = this.updateNetconfAccessPoint(dialog, timedOut);
        if (typeof result === 'number') return result;
        const update = result.finally(() => sceUtility.pendingNetconfUpdates.delete(dialog));
        sceUtility.pendingNetconfUpdates.set(dialog, update);
        return update;
    }

    private updateNetconfAccessPoint(dialog: NetconfDialog, timedOut: boolean) {
        const apctl = this.apctl;
        const status = apctl.connectionResult;
        if (status === 0 || dialog.action === NetconfAction.ShowAccessPointStatus || status === SceKernelErrors.ERROR_NET_APCTL_NOT_INITIALIZED) {
            if (status === 0 && dialog.profile !== undefined) {
                const saved = this.setNetParamLatestID(dialog.profile);
                return typeof saved === 'number' ? this.finishNetconf(dialog, saved) :
                    saved.then(result => this.finishNetconf(dialog, result));
            }
            return this.finishNetconf(dialog, status);
        }
        if (timedOut) {
            if (dialog.profile !== undefined && apctl.associationPending) apctl.sceNetApctlDisconnect();
            return this.finishNetconf(dialog, status);
        }
        if (apctl.associationPending) return 0;
        if (dialog.profile !== undefined) return this.finishNetconf(dialog, status);
        const connect = (profile: number) => {
            const result = apctl.sceNetApctlConnect(profile);
            if (result === 0) dialog.profile = profile;
            return result ? this.finishNetconf(dialog, result) : 0;
        };
        if (dialog.action === NetconfAction.ConnectLastAccessPoint) {
            return this.registry.withPersistedRegistry(() => connect(this.registry.getNetworkLatestId()));
        }
        const profile = Object.keys(this.context.config.wlanProfiles).map(Number).find(id => Number.isInteger(id) && id >= 1 && id <= 24) ?? 1;
        return connect(profile);
    }

    private updateNetconfAdhoc(dialog: NetconfDialog, timedOut: boolean) {
        const adhoc = this.context.moduleManager.getByName('sceNetAdhocctl').getInstance(sceNetAdhocctl)!;
        if (this.context.netManager.adhocGroup === dialog.group && adhoc.connected && !adhoc.transitioning) {
            return this.finishNetconf(dialog, 0);
        }
        if (timedOut) return this.finishNetconf(dialog, SceKernelErrors.ERROR_NET_ADHOCCTL_TIMEOUT);
        if (adhoc.transitioning) return 0;
        if (dialog.started) return this.finishNetconf(dialog, SceKernelErrors.ERROR_NET_ADHOCCTL_DISCONNECTED);

        let result: number | undefined;
        if (dialog.action === NetconfAction.JoinAdhoc) {
            result = adhoc.joinDiscoveredNetwork(dialog.group);
            if (result === undefined) {
                const scan = adhoc.sceNetAdhocctlScan();
                return scan ? this.finishNetconf(dialog, scan) : 0;
            }
        } else {
            result = dialog.action === NetconfAction.CreateAdhoc ?
                adhoc.sceNetAdhocctlCreate(dialog.group) : adhoc.sceNetAdhocctlConnect(dialog.group);
        }
        if (result === 0) dialog.started = true;
        return result ? this.finishNetconf(dialog, result) : 0;
    }

    private finishNetconf(dialog: NetconfDialog, result: number) {
        dialog.pointer.sliceFrom(PspUtilityDialogCommon.struct.offsetOfField('result')).writeInt32(result);
        dialog.status = DialogStepEnum.SUCCESS;
        return 0;
    }

    @nativeFunction(0xF6269B82, 150)
    @U32 sceUtilityOskInitStart(@PTR pointer: Stream | null) {
        const error = this.validateDialogRequest(pointer, [0x40, 0x44]);
        if (error || !pointer) return error;
        const header = pointer.clone();
        const base = PspUtilityDialogCommon.struct.read(header);
        const count = header.readInt32();
        const data = this.context.memory.getPointerStream(header.readUInt32());
        if (count < 1) return SceKernelErrors.ERROR_UTILITY_INVALID_PARAM_SIZE;
        if (!data || data.available < count * OskField.struct.length) return SceKernelErrors.ERROR_UTILITY_INVALID_PARAM_ADDR;
        const fields: OskField[] = [];
        for (let i = 0; i < count; i++) {
            const field = OskField.struct.read(data);
            const output = this.context.memory.getPointerStream(field.output);
            if (field.capacity && (!output || output.available < field.capacity * 2)) {
                return SceKernelErrors.ERROR_UTILITY_INVALID_PARAM_ADDR;
            }
            fields.push(field);
        }
        const dialog: OskDialog = {pointer, base, data, fields, index: 0, status: DialogStepEnum.INIT};
        this.dialogType = DialogType.Osk;
        this.osk = dialog;
        this.context.threadManager.clock.schedule(300000, sceUtility.oskReady({utility: this, dialog}));
        return 0;
    }

    @nativeFunction(0xF3F76017, 150)
    @U32 sceUtilityOskGetStatus() {
        if (this.dialogType !== DialogType.Osk) return SceKernelErrors.ERROR_UTILITY_WRONG_TYPE;
        return this.osk?.status ?? DialogStepEnum.NONE;
    }

    @nativeFunction(0x4B85C861, 150)
    @U32 sceUtilityOskUpdate(@I32 _animationSpeed: number, @THREAD thread: Thread) {
        if (this.dialogType !== DialogType.Osk) return SceKernelErrors.ERROR_UTILITY_WRONG_TYPE;
        const dialog = this.osk;
        if (dialog?.status !== DialogStepEnum.PROCESSING) return SceKernelErrors.ERROR_UTILITY_INVALID_STATUS;
        if (!sceUtility.pendingKeyboards.has(dialog)) this.openKeyboard(dialog);
        return this.delayUtilityCall(thread, 800, 0);
    }

    private readOskText(address: number, limit: number) {
        const stream = this.context.memory.getPointerStream(address);
        let text = '';
        while (stream && stream.available >= 2 && text.length < limit) {
            const unit = stream.readUInt16();
            if (!unit) break;
            text += String.fromCharCode(unit);
        }
        return text;
    }

    private openKeyboard(dialog: OskDialog) {
        const {base, fields, index} = dialog;
        const field = fields[index];
        const maxLength = Math.max(0, Math.min(field.capacity - 1, field.limit || field.capacity));
        const value = this.readOskText(field.initial, maxLength);
        sceUtility.pendingKeyboards.add(dialog);
        const complete = (answer: SystemMessageResult) => {
            if (!sceUtility.pendingKeyboards.delete(dialog) || answer === undefined ||
                this.osk !== dialog || this.context.threadManager.running === false) return;
            const accepted = typeof answer === 'string';
            const text = accepted ? normalizeOskText(answer, field.type, maxLength) : value;
            if (field.capacity) {
                const output = this.context.memory.getPointerStream(field.output)!;
                for (let i = 0; i < text.length; i++) output.writeUInt16(text.charCodeAt(i));
                output.writeUInt16(0);
            }
            const offset = index * OskField.struct.length + OskField.struct.offsetOfField('result');
            dialog.data.sliceFrom(offset).writeInt32(accepted ? OskResult.Changed : OskResult.Cancelled);
            if (++dialog.index === fields.length) {
                dialog.pointer.sliceFrom(PspUtilityDialogCommon.struct.offsetOfField('result')).writeInt32(0);
                dialog.status = DialogStepEnum.SUCCESS;
            }
            this.context.threadManager.eventOcurred?.();
        };
        const show = this.context.showSystemMessage;
        // Jpcsp calls the word at offset 24 showInputText. Driver 76 sets both visibility words to one.
        const showInputText = field.reserved === 1;
        const response = show ? show(this.readOskText(field.description, 1024), {
            language: base.language, swapButtons: base.buttonSwap === ButtonPreference.JAP,
            input: {value, maxLength, type: field.type, password: !!field.hide && !showInputText},
        }) : null;
        if (response instanceof Promise) void response.then(complete, () => complete(null));
        else complete(response);
    }

    @nativeFunction(0x3DFAEBA9, 150)
    @U32 sceUtilityOskShutdownStart() {
        if (this.dialogType !== DialogType.Osk) return SceKernelErrors.ERROR_UTILITY_WRONG_TYPE;
        const dialog = this.osk;
        if (dialog?.status !== DialogStepEnum.SUCCESS) return SceKernelErrors.ERROR_UTILITY_INVALID_STATUS;
        dialog.status = DialogStepEnum.SHUTDOWN;
        this.context.threadManager.clock.schedule(40000, sceUtility.oskEnded({utility: this, dialog}));
        return 0;
    }

    @nativeFunction(0x16D02AF0, 150)
    @U32 sceUtilityNpSigninInitStart(@PTR pointer: Stream | null) {
        if (this.dialogBusy) return SceKernelErrors.ERROR_UTILITY_INVALID_STATUS;
        if (pointer && (pointer.byteOffset & 3)) return SceKernelErrors.ERROR_UTILITY_INVALID_PARAM_ADDR;
        const error = this.validateDialogRequest(pointer, [npSigninSize], true);
        if (error || !pointer) return error;
        const {controller, threadManager} = this.context;
        const buttonSwap = pointer.sliceFrom(8).readInt32();
        this.dialogType = DialogType.NpSignin;
        this.npSignin = {
            pointer: pointer.sliceWithLength(0, npSigninSize),
            status: DialogStepEnum.INIT,
            transition: threadManager.clock.microseconds + npSigninInitDelay,
            cancelButton: buttonSwap === ButtonPreference.JAP ? PspCtrlButtons.cross : PspCtrlButtons.circle,
            previousButtons: controller.data.buttons,
        };
        return 0;
    }

    private activeNpSignin() {
        const dialog = this.npSignin;
        if (!dialog || this.context.threadManager.clock.microseconds < dialog.transition) return dialog;
        if (dialog.status === DialogStepEnum.SHUTDOWN) {
            this.npSignin = undefined;
            return;
        }
        if (dialog.status === DialogStepEnum.INIT) {
            dialog.status = DialogStepEnum.PROCESSING;
            dialog.transition += npSigninCancelWindow;
        } else if (dialog.status === DialogStepEnum.PROCESSING && dialog.outcome !== undefined) {
            dialog.status = DialogStepEnum.SUCCESS; // The dialog finished, regardless of the sign-in result.
        }
        return dialog;
    }

    @nativeFunction(0x86ABDB1B, 150)
    @U32 sceUtilityNpSigninGetStatus() {
        if (this.dialogType !== DialogType.NpSignin) return SceKernelErrors.ERROR_UTILITY_WRONG_TYPE;
        return this.activeNpSignin()?.status ?? DialogStepEnum.NONE;
    }

    @nativeFunction(0xF3FBC572, 150)
    @U32 sceUtilityNpSigninUpdate(@I32 _animationSpeed: number) {
        if (this.dialogType !== DialogType.NpSignin) return SceKernelErrors.ERROR_UTILITY_WRONG_TYPE;
        const dialog = this.activeNpSignin();
        if (dialog?.status !== DialogStepEnum.PROCESSING) return SceKernelErrors.ERROR_UTILITY_INVALID_STATUS;
        if (dialog.outcome !== undefined) return 0;
        const {controller, threadManager} = this.context;
        const now = threadManager.clock.microseconds;
        const buttons = controller.data.buttons;
        const canceled = (buttons & ~dialog.previousButtons & dialog.cancelButton) !== 0;
        dialog.previousButtons = buttons;
        if (canceled || now >= dialog.transition) {
            dialog.outcome = canceled ? NpSigninOutcome.Canceled : NpSigninOutcome.Failed;
            dialog.transition = now + npSigninCloseDelay;
        }
        return 0;
    }

    @nativeFunction(0xE19C97D6, 150)
    @U32 sceUtilityNpSigninShutdownStart() {
        if (this.dialogType !== DialogType.NpSignin) return SceKernelErrors.ERROR_UTILITY_WRONG_TYPE;
        const dialog = this.activeNpSignin();
        if (dialog?.status !== DialogStepEnum.SUCCESS || dialog.outcome === undefined) {
            return SceKernelErrors.ERROR_UTILITY_INVALID_STATUS;
        }
        const result = dialog.outcome === NpSigninOutcome.Canceled ? 2 : npAuthServiceDown;
        dialog.pointer.sliceFrom(0x1c).writeUInt32(result);
        dialog.pointer.sliceFrom(PspUtilityDialogCommon.struct.length).writeUInt32(dialog.outcome);
        dialog.status = DialogStepEnum.SHUTDOWN;
        dialog.transition = this.context.threadManager.clock.microseconds + npSigninCloseDelay;
        return 0;
    }

    @nativeFunction(0xA7BB7C67, 500)
    @U32 sceUtilityPsnInitStart(@PTR pointer: Stream | null) {
        return this.startOnlineDialog(DialogType.Psn, pointer, psnRequestSize);
    }

    @nativeFunction(0x094198B8, 500)
    @U32 sceUtilityPsnGetStatus() { return this.onlineDialogStatus(DialogType.Psn); }

    @nativeFunction(0x0940A1B9, 500)
    @U32 sceUtilityPsnUpdate(@I32 _animationSpeed: number) { return this.updateOnlineDialog(DialogType.Psn); }

    @nativeFunction(0xC130D441, 500)
    @U32 sceUtilityPsnShutdownStart() { return this.closeOnlineDialog(DialogType.Psn); }

    @nativeFunction(0xDA97F1AA, 500)
    @U32 sceUtilityStoreCheckoutInitStart(@PTR pointer: Stream | null) {
        return this.startOnlineDialog(DialogType.StoreCheckout, pointer, storeCheckoutRequestSize);
    }

    @nativeFunction(0x3AAD51DC, 500)
    @U32 sceUtilityStoreCheckoutGetStatus() { return this.onlineDialogStatus(DialogType.StoreCheckout); }

    @nativeFunction(0xB8592D5F, 500)
    @U32 sceUtilityStoreCheckoutUpdate(@I32 _animationSpeed: number) { return this.updateOnlineDialog(DialogType.StoreCheckout); }

    @nativeFunction(0x54A5C62F, 500)
    @U32 sceUtilityStoreCheckoutShutdownStart() { return this.closeOnlineDialog(DialogType.StoreCheckout); }

    private startOnlineDialog(type: DialogType.Psn | DialogType.StoreCheckout, pointer: Stream | null, size: number) {
        if (pointer && (pointer.byteOffset & 3)) return SceKernelErrors.ERROR_UTILITY_INVALID_PARAM_ADDR;
        const error = this.validateDialogRequest(pointer, [size]);
        if (error || !pointer) return error;
        this.dialogType = type;
        this.onlineDialog = {
            pointer: pointer.sliceWithLength(0, size),
            status: DialogStepEnum.INIT,
            transition: this.context.threadManager.clock.microseconds + npSigninInitDelay,
        };
        return 0;
    }

    private activeOnlineDialog() {
        const dialog = this.onlineDialog;
        if (!dialog || this.context.threadManager.clock.microseconds < dialog.transition) return dialog;
        if (dialog.status === DialogStepEnum.INIT) dialog.status = DialogStepEnum.PROCESSING;
        else if (dialog.status === DialogStepEnum.SHUTDOWN) this.onlineDialog = undefined;
        return this.onlineDialog;
    }

    private onlineDialogStatus(type: DialogType.Psn | DialogType.StoreCheckout) {
        if (this.dialogType !== type) return SceKernelErrors.ERROR_UTILITY_WRONG_TYPE;
        return this.activeOnlineDialog()?.status ?? DialogStepEnum.NONE;
    }

    private updateOnlineDialog(type: DialogType.Psn | DialogType.StoreCheckout) {
        if (this.dialogType !== type) return SceKernelErrors.ERROR_UTILITY_WRONG_TYPE;
        const dialog = this.activeOnlineDialog();
        if (dialog?.status !== DialogStepEnum.PROCESSING) return SceKernelErrors.ERROR_UTILITY_INVALID_STATUS;
        const {showSystemMessage, threadManager} = this.context;
        const pending = sceUtility.pendingOnlineDialogs;
        if (pending.has(dialog)) return 0;
        const complete = (answer: SystemMessageResult) => {
            pending.delete(dialog);
            if (answer === undefined || this.onlineDialog !== dialog || threadManager.running === false) return;
            const result = answer === false || answer === null ? 1 : npAuthServiceDown;
            const offset = PspUtilityDialogCommon.struct.offsetOfField('result');
            dialog.pointer.sliceFrom(offset).writeUInt32(result);
            dialog.status = DialogStepEnum.SUCCESS;
            threadManager.eventOcurred();
        };
        if (!showSystemMessage) {
            complete(true);
            return 0;
        }

        const {language, buttonSwap} = PspUtilityDialogCommon.struct.read(dialog.pointer.slice());
        const service = type === DialogType.Psn ? 'PlayStation Network' : 'PlayStation Store';
        const message = language === PspLanguages.SPANISH ? `${service} no está disponible.` :
            language === PspLanguages.JAPANESE ? `${service} は現在利用できません。` : `${service} is unavailable.`;
        pending.add(dialog);
        try {
            const response = showSystemMessage(message, {language, swapButtons: buttonSwap === ButtonPreference.JAP, canCancel: true});
            if (response instanceof Promise) void response.then(complete, () => complete(true));
            else complete(response);
        } catch {
            complete(true);
        }
        return 0;
    }

    private closeOnlineDialog(type: DialogType.Psn | DialogType.StoreCheckout) {
        if (this.dialogType !== type) return SceKernelErrors.ERROR_UTILITY_WRONG_TYPE;
        const dialog = this.activeOnlineDialog();
        if (dialog?.status !== DialogStepEnum.SUCCESS) return SceKernelErrors.ERROR_UTILITY_INVALID_STATUS;
        dialog.status = DialogStepEnum.SHUTDOWN;
        dialog.transition = this.context.threadManager.clock.microseconds + 40_000;
        return 0;
    }

    @nativeFunction(0x28D35634, 350)
    @U32 sceUtilityGetAuthName(@U32 address: number) {
        const {memory, moduleManager} = this.context;
        if (!memory.isValidRange(address, 64)) return SceKernelErrors.ERROR_UTILITY_INVALID_PARAM_ADDR;
        const output = memory.getPointerStream(address, 64)!;
        const registry = moduleManager.getByName('sceReg').getInstance(sceReg)!;
        output.writeString(registry.getMessengerAuthName().slice(0, 64).padEnd(64, '\0'));
        return 0;
    }

    @nativeFunction(0xECE1D3E5, 350)
    @U32 sceUtilitySetAuthName(@U32 address: number) {
        const {memory, moduleManager} = this.context;
        const size = Math.min(64, memory.validRangeSize(address));
        if (!size) return SceKernelErrors.ERROR_UTILITY_INVALID_PARAM_ADDR;
        const input = memory.getPointerStream(address, size)!;
        const registry = moduleManager.getByName('sceReg').getInstance(sceReg)!;
        return registry.setMessengerAuthName(input.readStringz(size)) ? 0 : SceKernelErrors.ERROR_UTILITY_IS_UNKNOWN;
    }

    @nativeFunction(0x0251B134, 150)
    @U32 sceUtilityScreenshotInitStart(@PTR pointer: Stream | null) {
        const error = this.validateDialogRequest(pointer, screenshotParameterSizes);
        if (error || !pointer) return error;
        const startupType = pointer.sliceFrom(0x30).readUInt32();
        const mode = screenshotStartupMode(startupType);
        const continuous = mode === ScreenshotStartMode.ContinuousAuto || mode === ScreenshotStartMode.ContinuousFinish;
        const prompt = startupType === ScreenshotStartMode.Prompt || startupType === ScreenshotStartMode.PromptList;
        const list = startupType === ScreenshotStartMode.PromptList || startupType === ScreenshotStartMode.List;
        if (!prompt && !list && startupType !== ScreenshotStartMode.Automatic && !continuous) return SceKernelErrors.ERROR_UTILITY_IS_UNKNOWN;
        pointer.sliceFrom(0x34).writeUInt32(0);
        this.dialogType = DialogType.Screenshot;
        this.screenshot = {pointer, continuous, prompt, list, status: DialogStepEnum.INIT,
            transition: this.context.threadManager.clock.microseconds + 1};
        return 0;
    }

    private activeScreenshot() {
        const dialog = this.screenshot;
        if (!dialog) return;
        if (this.context.threadManager.clock.microseconds >= dialog.transition) {
            if (dialog.status === DialogStepEnum.INIT) dialog.status = DialogStepEnum.PROCESSING;
            if (dialog.status === DialogStepEnum.SHUTDOWN) this.screenshot = undefined;
        }
        return this.screenshot;
    }

    @nativeFunction(0xD81957B7, 150)
    @U32 sceUtilityScreenshotGetStatus() {
        if (this.dialogType !== DialogType.Screenshot) return SceKernelErrors.ERROR_UTILITY_WRONG_TYPE;
        return this.activeScreenshot()?.status ?? DialogStepEnum.NONE;
    }

    @nativeFunction(0xAB083EA9, 150, {disableInsideInterrupt: true})
    @U32 sceUtilityScreenshotUpdate(@I32 _animationSpeed: number, @THREAD thread: Thread) {
        if (this.dialogType !== DialogType.Screenshot) return SceKernelErrors.ERROR_UTILITY_WRONG_TYPE;
        const dialog = this.activeScreenshot();
        if (!dialog || sceUtility.pendingScreenshots.has(dialog)) return SceKernelErrors.ERROR_UTILITY_INVALID_STATUS;
        if (dialog.status === DialogStepEnum.SCREENSHOT_READY) return 0;
        if (dialog.status !== DialogStepEnum.PROCESSING) return SceKernelErrors.ERROR_UTILITY_INVALID_STATUS;
        if (dialog.continuous) {
            dialog.status = DialogStepEnum.SCREENSHOT_READY;
            return 0;
        }
        return this.captureScreenshot(dialog, thread);
    }

    @nativeFunction(0x86A03A27, 500, {disableInsideInterrupt: true})
    @U32 sceUtilityScreenshotContStart(@U32 address: number, @THREAD thread: Thread) {
        if (this.dialogType !== DialogType.Screenshot) return SceKernelErrors.ERROR_UTILITY_WRONG_TYPE;
        const dialog = this.activeScreenshot();
        if (dialog?.status !== DialogStepEnum.SCREENSHOT_READY || sceUtility.pendingScreenshots.has(dialog)) {
            return SceKernelErrors.ERROR_UTILITY_INVALID_STATUS;
        }
        // PSPSDK declares no argument. Only a recognizable screenshot block overrides InitStart's block.
        const explicit = address && !(address & 3) ? this.context.memory.getPointerStream(address) : null;
        const pointer = explicit && !this.validateDialogRequest(explicit, screenshotParameterSizes, true) ? explicit : dialog.pointer;
        const startupType = pointer.sliceFrom(0x30).readUInt32();
        if (startupType === ScreenshotSeriesMode.Finish) {
            pointer.sliceFrom(0x1c).writeUInt32(dialog.seriesResult ?? 0);
            dialog.status = DialogStepEnum.SUCCESS;
            return 0;
        }
        if (startupType !== ScreenshotSeriesMode.Capture && screenshotStartupMode(startupType) !== ScreenshotStartMode.ContinuousAuto) {
            return SceKernelErrors.ERROR_SCREENSHOT_CONT_MODE_NOT_INIT;
        }
        return this.captureScreenshot(dialog, thread, pointer, startupType === ScreenshotSeriesMode.Capture);
    }

    private captureScreenshot(dialog: ScreenshotDialog, thread: Thread, pointer = dialog.pointer, continueSeries = false) {
        if (!thread.state.IC || !thread.manager.dispatchEnabled) return SceKernelErrors.ERROR_KERNEL_WAIT_CAN_NOT_WAIT;
        if (continueSeries) pointer.sliceFrom(0x34).writeUInt32(0);
        const active = () => this.screenshot === dialog && thread.manager.running;
        const finish = (result: number) => {
            if (!active()) return 0;
            pointer.sliceFrom(0x1c).writeUInt32(result);
            pointer.sliceFrom(0x34).writeUInt32(1);
            if (continueSeries) dialog.seriesResult = result;
            dialog.status = continueSeries ? DialogStepEnum.SCREENSHOT_READY : DialogStepEnum.SUCCESS;
            return 0;
        };
        if (!this.context.config.memoryStickInserted) return finish(SceKernelErrors.ERROR_SCREENSHOT_NO_MEMORY_STICK);
        const browse = dialog.list && !dialog.prompt;
        const frame = browse ? undefined : readScreenshot(this.context.memory, pointer);
        if (typeof frame === 'number') return finish(frame);
        if ((dialog.prompt || browse) && !this.context.showSystemMessage) return finish(1);
        const {language, buttonSwap} = PspUtilityDialogCommon.struct.read(pointer.slice());
        const swapButtons = buttonSwap === ButtonPreference.JAP;
        const directory = frame?.directory ?? screenshotTitleId(pointer);
        const run = async () => {
            if (dialog.prompt) {
                const message = language === PspLanguages.SPANISH ? '¿Guardar esta captura?' : 'Save this screenshot?';
                const answer = await Promise.resolve(this.context.showSystemMessage!(message, {language, swapButtons,
                    yesNo: true, defaultNo: true})).catch(() => null);
                if (answer === undefined || !active()) return 0;
                if (answer !== true) return finish(1); // SCE_UTILITY_DIALOG_RESULT_CANCEL
            }
            let selected: string | undefined;
            if (dialog.list) {
                const choice = await this.showScreenshotList(directory, language, swapButtons, active, frame?.imageFormat);
                if (choice === undefined || !active()) return 0;
                if (typeof choice === 'number') return finish(choice);
                if (choice === null) return finish(1);
                selected = choice;
            }
            return finish(frame ? await writeScreenshot(this.context.fileManager, frame, selected)
                .catch(() => SceKernelErrors.ERROR_SCREENSHOT_WRITE_IMAGE) : 0);
        };
        sceUtility.pendingScreenshots.add(dialog);
        return run().finally(() => sceUtility.pendingScreenshots.delete(dialog));
    }

    private async showScreenshotList(directory: string, language: PspLanguages, swapButtons: boolean,
        active: () => boolean, imageFormat?: number) {
        const {fileManager, config, showSystemMessage} = this.context;
        if (!showSystemMessage) return null;
        const files = await listScreenshots(fileManager, directory, imageFormat);
        if (typeof files === 'number') return files;
        if (!active()) return;
        const entries: SavedataPreview[] = files.map(file => ({...file, title: '', saveTitle: '', detail: '', broken: false}));
        if (imageFormat !== undefined) entries.unshift({empty: true, name: '', title: '', saveTitle: '', detail: '',
            modified: 0, size: 0, broken: false});
        const {port1, port2} = new MessageChannel();
        port1.onmessage = async ({data: index}: MessageEvent<number>) => {
            const file = entries[index];
            if (!file || file.empty) return;
            const bytes = await readScreenshotPreview(fileManager, directory, file.name).catch(() => undefined);
            if (!active()) return;
            const preview: ScreenshotPreviewResponse = {index, bytes};
            port1.postMessage(preview);
        };
        try {
            const answer = await showSystemMessage('', {language, swapButtons, savedata: {
                phase: 'list', entries, selected: 0, saving: imageFormat !== undefined, screenshotPreviews: port2,
                dateFormat: config.dateFormat, use12HourClock: config.use12HourClock,
            }});
            if (answer === undefined) return;
            return typeof answer === 'string' && entries.some(entry => entry.name === answer) ? answer : null;
        } catch {
            return null;
        } finally {
            port1.close();
            port2.close();
        }
    }

    @nativeFunction(0xF9E0008C, 150)
    @U32 sceUtilityScreenshotShutdownStart() {
        if (this.dialogType !== DialogType.Screenshot) return SceKernelErrors.ERROR_UTILITY_WRONG_TYPE;
        const dialog = this.activeScreenshot();
        if (dialog?.status !== DialogStepEnum.SUCCESS) return SceKernelErrors.ERROR_UTILITY_INVALID_STATUS;
        dialog.status = DialogStepEnum.SHUTDOWN;
        dialog.transition = this.context.threadManager.clock.microseconds + 2000;
        return 0;
    }

    @nativeFunction(0x24AC31EB, 150)
    @U32 sceUtilityGamedataInstallInitStart(@PTR pointer: Stream | null, @THREAD caller: Thread) {
        const error = this.validateDialogRequest(pointer, [0x590, 0x598]);
        if (error || !pointer) return error;
        const header = pointer.clone();
        const base = PspUtilityDialogCommon.struct.read(header);
        const mode = header.readInt32();
        const game = header.readString(13).split('\0', 1)[0];
        header.skipThis(3);
        const directory = game + header.readString(20).split('\0', 1)[0];
        if (!game || !validGameInstallName(directory)) return SceKernelErrors.ERROR_ERRNO_INVALID_ARGUMENT;
        if (caller.state.insideInterrupt || !caller.state.IC || !caller.manager.dispatchEnabled) {
            return SceKernelErrors.ERROR_KERNEL_WAIT_CAN_NOT_WAIT;
        }
        const sfo = PspUtilitySavedataSFOParam.struct.read(header);
        const install = this.gameInstall = new GameDataInstall(this.context, pointer, mode, savedataPath + directory,
            directory, sfo, base.language, base.buttonSwap === ButtonPreference.JAP);
        return install.prepare().then(result => {
            if (result === 0) this.dialogType = DialogType.GameInstall;
            return result;
        });
    }

    @nativeFunction(0xB57E95D9, 150)
    @U32 sceUtilityGamedataInstallGetStatus() {
        if (this.dialogType !== DialogType.GameInstall) return SceKernelErrors.ERROR_UTILITY_WRONG_TYPE;
        return this.gameInstall?.status ?? DialogStepEnum.NONE;
    }

    @nativeFunction(0x4AECD179, 150)
    @U32 sceUtilityGamedataInstallUpdate(@I32 _animationSpeed: number, @THREAD thread: Thread) {
        if (this.dialogType !== DialogType.GameInstall) return SceKernelErrors.ERROR_UTILITY_WRONG_TYPE;
        return this.gameInstall?.update(thread) ?? SceKernelErrors.ERROR_UTILITY_INVALID_STATUS;
    }

    @nativeFunction(0x180F7B62, 150)
    @U32 sceUtilityGamedataInstallAbort() {
        if (this.dialogType !== DialogType.GameInstall) return SceKernelErrors.ERROR_UTILITY_WRONG_TYPE;
        return this.gameInstall?.abort() ?? SceKernelErrors.ERROR_UTILITY_INVALID_STATUS;
    }

    @nativeFunction(0x32E32DCB, 150)
    @U32 sceUtilityGamedataInstallShutdownStart() {
        if (this.dialogType !== DialogType.GameInstall) return SceKernelErrors.ERROR_UTILITY_WRONG_TYPE;
        return this.gameInstall?.shutdown() ?? SceKernelErrors.ERROR_UTILITY_INVALID_STATUS;
    }

    @nativeFunction(0x1281DA8E, 150)
    @U32 sceUtilityInstallInitStart(@PTR pointer: Stream | null) {
        if (pointer && (pointer.byteOffset & 3)) return SceKernelErrors.ERROR_UTILITY_INVALID_PARAM_ADDR;
        const error = this.validateDialogRequest(pointer, [installedTitleRequestSize]);
        if (error || !pointer) return error;
        if (!validGameInstallName(pointer.sliceFrom(0x34).readStringz(13))) return SceKernelErrors.ERROR_ERRNO_INVALID_ARGUMENT;
        this.dialogType = DialogType.InstalledTitle;
        this.installedTitle = {
            pointer: pointer.sliceWithLength(0, installedTitleRequestSize),
            status: DialogStepEnum.INIT,
            transition: this.context.threadManager.clock.microseconds + 1,
        };
        return 0;
    }

    private activeInstalledTitle() {
        const dialog = this.installedTitle;
        if (!dialog || this.context.threadManager.clock.microseconds < dialog.transition) return dialog;
        if (dialog.status === DialogStepEnum.SHUTDOWN) {
            this.installedTitle = undefined;
            return;
        }
        if (dialog.status === DialogStepEnum.INIT) dialog.status = DialogStepEnum.PROCESSING;
        return dialog;
    }

    @nativeFunction(0xC4700FA3, 150)
    @U32 sceUtilityInstallGetStatus() {
        if (this.dialogType !== DialogType.InstalledTitle) return SceKernelErrors.ERROR_UTILITY_WRONG_TYPE;
        return this.activeInstalledTitle()?.status ?? DialogStepEnum.NONE;
    }

    @nativeFunction(0xA03D29BA, 150, {disableInsideInterrupt: true})
    @U32 sceUtilityInstallUpdate(@I32 _animationSpeed: number, @THREAD thread: Thread) {
        if (this.dialogType !== DialogType.InstalledTitle) return SceKernelErrors.ERROR_UTILITY_WRONG_TYPE;
        const dialog = this.activeInstalledTitle();
        if (dialog?.status !== DialogStepEnum.PROCESSING || sceUtility.pendingInstalledTitle.has(dialog)) {
            return SceKernelErrors.ERROR_UTILITY_INVALID_STATUS;
        }
        if (!thread.state.IC || !thread.manager.dispatchEnabled) return SceKernelErrors.ERROR_KERNEL_WAIT_CAN_NOT_WAIT;
        const {config, loadExecInstalledTitle, threadManager} = this.context;
        const finish = () => {
            sceUtility.pendingInstalledTitle.delete(dialog);
            if (threadManager.running && this.installedTitle === dialog) {
                dialog.pointer.sliceFrom(0x1c).writeInt32(-1);
                dialog.status = DialogStepEnum.SUCCESS;
            }
            return 0;
        };
        const game = dialog.pointer.sliceFrom(0x34).readStringz(13);
        const hasKey = dialog.pointer.sliceFrom(0x54).readBytes(16).some(byte => byte !== 0);
        if (!loadExecInstalledTitle || !config.memoryStickInserted || hasKey || !validGameInstallName(game)) return finish();

        sceUtility.pendingInstalledTitle.add(dialog);
        return loadExecInstalledTitle(`ms0:/PSP/GAME/${game}/EBOOT.PBP`).then(finish, finish);
    }

    @nativeFunction(0x5EF1C24A, 150)
    @U32 sceUtilityInstallShutdownStart() {
        if (this.dialogType !== DialogType.InstalledTitle) return SceKernelErrors.ERROR_UTILITY_WRONG_TYPE;
        const dialog = this.activeInstalledTitle();
        if (dialog?.status !== DialogStepEnum.SUCCESS) return SceKernelErrors.ERROR_UTILITY_INVALID_STATUS;
        dialog.status = DialogStepEnum.SHUTDOWN;
        dialog.transition = this.context.threadManager.clock.microseconds + 2000;
        return 0;
    }

    @nativeFunction(0xC492F751, 150)
    @U32 sceUtilityGameSharingInitStart(@PTR pointer: Stream | null) {
        const error = this.validateDialogRequest(pointer, [0x50, legacyGameSharingRequestSize, gameSharingRequestSize]);
        if (error || !pointer) return error;
        if (pointer.byteOffset & 3) return SceKernelErrors.ERROR_UTILITY_INVALID_PARAM_ADDR;
        const requestSize = pointer.clone().readUInt32();
        const entry = pointer.sliceFrom(0x48).readUInt32();
        const {controller, memory, threadManager} = this.context;
        let file = 0, mode = 1, address = 0, size = 0;
        let upload: GameSharingUpload | undefined;
        if (requestSize === legacyGameSharingRequestSize) {
            if (!entry || (entry & 3) || !memory.isValidRange(entry, 4)) return SceKernelErrors.ERROR_UTILITY_INVALID_PARAM_ADDR;
            upload = {entry, argument: pointer.sliceFrom(0x44).readUInt32(), written: 0};
        } else {
            if (requestSize !== gameSharingRequestSize || entry) return SceKernelErrors.ERROR_UTILITY_IS_UNKNOWN;
            const request = pointer.sliceFrom(0x50);
            const pathAddress = request.readUInt32();
            mode = request.readUInt32();
            const type = request.readUInt32();
            address = request.readUInt32();
            size = request.readUInt32();
            if ((mode !== 1 && mode !== 2) || (type !== 1 && type !== 2)) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ARGUMENT;
            if (type === 1) {
                if (!pathAddress) return SceKernelErrors.ERROR_UTILITY_INVALID_PARAM_ADDR;
                file = pathAddress;
            } else if (size < 4 || size > gameSharingMaxBytes || !memory.isValidRange(address, size)) {
                return SceKernelErrors.ERROR_UTILITY_INVALID_PARAM_ADDR;
            }
        }
        const fileLength = file ? Math.min(1024, memory.validRangeSize(file)) : 0;
        const path = fileLength ? memory.getPointerStream(file, fileLength)?.readStringz(fileLength) : undefined;
        if (file && !path) return SceKernelErrors.ERROR_UTILITY_INVALID_PARAM_ADDR;
        const name = pointer.sliceFrom(0x38).readStringz(8).replace(/[^\x20-\x7e]/g, '').trim();
        const buttonSwap = pointer.sliceFrom(8).readInt32();
        this.gameSharing = {
            pointer: pointer.sliceWithLength(0, requestSize), name: name || 'EBOOT', path,
            address, size, upload, recipients: mode === 1 ? 1 : 4,
            status: DialogStepEnum.INIT, transition: threadManager.clock.microseconds + 200000,
            cancelButton: buttonSwap === ButtonPreference.JAP ? PspCtrlButtons.cross : PspCtrlButtons.circle,
            previousButtons: controller.data.buttons,
        };
        this.dialogType = DialogType.GameSharing;
        return 0;
    }

    private activeGameSharing() {
        const dialog = this.gameSharing;
        if (dialog && this.context.threadManager.clock.microseconds >= dialog.transition) {
            if (dialog.status === DialogStepEnum.SHUTDOWN) this.gameSharing = undefined;
            if (dialog.status === DialogStepEnum.INIT) dialog.status = DialogStepEnum.PROCESSING;
        }
        return this.gameSharing;
    }

    @nativeFunction(0x946963F3, 150)
    @U32 sceUtilityGameSharingGetStatus() {
        if (this.dialogType !== DialogType.GameSharing) return SceKernelErrors.ERROR_UTILITY_WRONG_TYPE;
        return this.activeGameSharing()?.status ?? DialogStepEnum.NONE;
    }

    @nativeFunction(0x7853182D, 150)
    @U32 sceUtilityGameSharingUpdate(@I32 _animationSpeed: number, @THREAD thread: Thread) {
        if (this.dialogType !== DialogType.GameSharing) return SceKernelErrors.ERROR_UTILITY_WRONG_TYPE;
        const dialog = this.activeGameSharing();
        if (dialog?.status !== DialogStepEnum.PROCESSING) return SceKernelErrors.ERROR_UTILITY_INVALID_STATUS;
        const {controller, showSystemMessage} = this.context;
        const buttons = controller.data.buttons;
        const canceled = (buttons & ~dialog.previousButtons & dialog.cancelButton) !== 0;
        dialog.previousButtons = buttons;
        if (canceled) {
            sceUtility.cancelGameSharing(this.context);
            return this.finishGameSharing(dialog, 2);
        }
        const factory = NetManager.gameSharingFactory;
        if (!factory) return this.finishGameSharing(dialog, SceKernelErrors.ERROR_UTILITY_IS_UNKNOWN);
        if (this.context.netManager?.wlanAvailable === false) {
            sceUtility.cancelGameSharing(this.context);
            return this.finishGameSharing(dialog, SceKernelErrors.ERROR_NET_ADHOCCTL_WLAN_SWITCH_OFF);
        }
        if (sceUtility.pendingGameSharing.has(this.context)) return 0;
        if (dialog.upload) return this.requestGameSharingUpload(dialog, thread, dialog.upload);
        const transfer = new AbortController();
        sceUtility.pendingGameSharing.set(this.context, transfer);
        const finish = (result: number) => {
            if (sceUtility.pendingGameSharing.get(this.context) !== transfer) return;
            sceUtility.cancelGameSharing(this.context);
            if (this.gameSharing === dialog) this.finishGameSharing(dialog, result);
        };
        const language = dialog.pointer.sliceFrom(4).readInt32();
        const spanish = language === PspLanguages.SPANISH;
        const dialogOptions = {language, swapButtons: dialog.cancelButton === PspCtrlButtons.cross};
        const players = new Map<string, SystemProgressRow>();
        const playerName = (nickname: string) => nickname.replace(/[\p{Cc}\p{Cf}]/gu, '').trim().slice(0, 32) || 'JSPspEmu';
        let waiting: AbortController | undefined;
        let progressPort: MessagePort | undefined;
        let prompting = false;
        const closeWaiting = () => {
            waiting?.abort();
            waiting = undefined;
            progressPort?.close();
            progressPort = undefined;
        };
        transfer.signal.addEventListener('abort', closeWaiting, {once: true});
        const showWaiting = () => {
            if (!showSystemMessage || waiting || prompting || transfer.signal.aborted) return;
            const view = waiting = new AbortController();
            const progress = players.size ? new MessageChannel() : undefined;
            if (progress) {
                progressPort = progress.port1;
                progressPort.postMessage([...players.values()]);
            }
            const message = progress ?
                (spanish ? 'Enviando el juego compartido…' : 'Sending the shared game…') :
                (spanish ? 'Esperando una solicitud de Game Sharing…' : 'Waiting for a Game Sharing request…');
            void Promise.resolve(showSystemMessage(message, {...dialogOptions, signal: view.signal,
                cancelOnly: true, progress: progress?.port2})).then(answer => {
                if (!view.signal.aborted && answer === null) finish(2);
            }, () => finish(SceKernelErrors.ERROR_UTILITY_IS_UNKNOWN));
        };
        void this.readSharePayload(dialog, thread).then(async data => {
            const room = this.context.netManager?.getGameSharingRoom();
            if (!data || transfer.signal.aborted) return finish(SceKernelErrors.ERROR_UTILITY_IS_UNKNOWN);
            showWaiting();
            const {gameTitle, config, netManager} = this.context;
            const fallbackTitle = gameTitle === 'unknown' ? dialog.name : gameTitle;
            const payloadInfo = sharedGameExtension(data) === 'pbp'
                ? await readGameInfo(new MemoryAsyncStream(data)).catch(() => undefined) : undefined;
            // The game uses the PSP station address, distinct from the transfer endpoint.
            const sent = await sendSharedGame(factory, {name: dialog.name, title: payloadInfo?.title ?? fallbackTitle,
                player: config.nickname, data, limit: dialog.recipients, room, hostMac: netManager?.mac}, transfer.signal, async (peer, signal) => {
                if (!showSystemMessage || signal.aborted) return false;
                closeWaiting();
                prompting = true;
                const player = playerName(peer.nickname);
                try {
                    return await showSystemMessage(spanish ? `¿Compartir el juego con «${player}»?` :
                        `Share the game with “${player}”?`, {...dialogOptions, yesNo: true, defaultNo: true, signal}) === true;
                } finally {
                    prompting = false;
                    showWaiting();
                }
            }, (peer, bytes, total) => {
                const key = mac2string(peer.mac);
                const percent = Math.floor(bytes * 100 / total);
                if (players.get(key)?.percent === percent) return;
                players.set(key, {label: playerName(peer.nickname), percent});
                if (progressPort) progressPort.postMessage([...players.values()]);
                else {
                    closeWaiting();
                    showWaiting();
                }
            });
            finish(sent ? 0 : SceKernelErrors.ERROR_UTILITY_IS_UNKNOWN);
        }).catch(() => finish(SceKernelErrors.ERROR_UTILITY_IS_UNKNOWN));
        return 0;
    }

    private requestGameSharingUpload(dialog: GameSharingDialog, thread: Thread, upload: GameSharingUpload) {
        if (upload.pending) {
            return upload.pending.inCallback ? 0 : this.finishGameSharing(dialog, SceKernelErrors.ERROR_KERNEL_WAIT_DELETE);
        }
        if (thread.state.insideInterrupt || !thread.state.IC || !thread.manager.dispatchEnabled) {
            return this.finishGameSharing(dialog, SceKernelErrors.ERROR_KERNEL_WAIT_CAN_NOT_WAIT);
        }
        // Keep the output words above the callback's four argument home slots.
        const output = (thread.state.SP - 8) & ~7;
        if (!thread.stackPartition.contains((output - 16) & Memory.MASK) || !thread.stackPartition.contains((output + 7) & Memory.MASK)) {
            return this.finishGameSharing(dialog, SceKernelErrors.ERROR_KERNEL_ILLEGAL_STACK_SIZE);
        }
        upload.pending = thread;
        return thread.state.continueAfterSyscall(sceUtility.beginGameSharingUpload({utility: this, dialog, thread, upload, output}));
    }

    private async readSharePayload(dialog: GameSharingDialog, thread: Thread) {
        if (dialog.program) return dialog.program.buffer;
        if (!dialog.path) return this.context.memory.getPointerU8Array(dialog.address, dialog.size).slice().buffer;
        const files = this.context.fileManager;
        const uri = files.resolveGuestPath(dialog.path, thread.workingDirectory);
        if (!uri) return;
        const handle = await files.openAsync(uri.path, FileOpenFlags.Read, 0);
        try {
            const size = handle.entry.size;
            if (size < 4 || size > gameSharingMaxBytes) return;
            const data = await handle.entry.readChunkAsync(0, size);
            if (data.byteLength === size) return data;
        } finally {
            handle.close();
        }
    }

    private finishGameSharing(dialog: GameSharingDialog, result: number) {
        dialog.pointer.sliceFrom(0x1c).writeUInt32(result);
        // The transfer result is separate from the common dialog result in both request layouts.
        const transferResult = result === 0 ? 1 : result;
        dialog.pointer.sliceFrom(0x4c).writeUInt32(transferResult);
        dialog.upload = undefined;
        dialog.program = undefined;
        dialog.status = DialogStepEnum.SUCCESS;
        return 0;
    }

    @nativeFunction(0xEFC6F80F, 150)
    @U32 sceUtilityGameSharingShutdownStart() {
        if (this.dialogType !== DialogType.GameSharing) return SceKernelErrors.ERROR_UTILITY_WRONG_TYPE;
        const dialog = this.activeGameSharing();
        if (dialog?.status !== DialogStepEnum.SUCCESS) return SceKernelErrors.ERROR_UTILITY_INVALID_STATUS;
        dialog.status = DialogStepEnum.SHUTDOWN;
        dialog.transition = this.context.threadManager.clock.microseconds + 40000;
        return 0;
    }

    @nativeFunction(0xCDC3AA41, 150)
    @U32 sceUtilityHtmlViewerInitStart(@PTR pointer: Stream | null) {
        if (this.activeHtmlViewer()) return SceKernelErrors.ERROR_UTILITY_INVALID_STATUS;
        if (pointer && (pointer.byteOffset & 3)) return SceKernelErrors.ERROR_UTILITY_INVALID_PARAM_ADDR;
        const error = this.validateDialogRequest(pointer, [0x70, 0x78, 0x80, 0x98, 0xa4, 0xa8], true);
        if (error || !pointer) return error;
        const size = pointer.clone().readUInt32();
        const options = pointer.sliceFrom(0x4c).readUInt32();
        const workspaceSize = size >= 0x98 && (options & 0x400) ? 0x480000 : 0x380000;
        const {controller, memoryManager, threadManager} = this.context;
        let workspace: MemoryPartition;
        try {
            workspace = memoryManager.userPartition.allocateLow(workspaceSize, 'HtmlViewer');
        } catch (error) {
            if (!(error instanceof OutOfMemoryError)) throw error;
            return SceKernelErrors.ERROR_KERNEL_FAILED_ALLOC_MEMBLOCK;
        }
        const address = this.readHtmlViewerAddress(pointer.sliceFrom(0x40).readUInt32()) ||
            this.readHtmlViewerAddress(pointer.sliceFrom(0x68).readUInt32());
        this.htmlViewer = {
            pointer: pointer.sliceWithLength(0, size),
            workspace,
            language: pointer.sliceFrom(4).readInt32(),
            url: this.htmlViewerWebUrl(address),
            status: DialogStepEnum.INIT,
            transition: threadManager.clock.microseconds + 200000,
            previousButtons: controller.data.buttons,
        };
        this.htmlViewerStarted = true;
        return 0;
    }

    private readHtmlViewerAddress(address: number) {
        const {memory} = this.context;
        const size = Math.min(8192, memory.validRangeSize(address));
        if (!size) return '';
        const bytes = memory.getPointerU8Array(address, size);
        const length = bytes.indexOf(0);
        return length <= 0 ? '' : String.fromCharCode(...bytes.subarray(0, length));
    }

    private htmlViewerWebUrl(address: string) {
        if (!/^https?:\/\//i.test(address) || /[^\x21-\x7e]|\\/.test(address)) return;
        try {
            const url = new URL(address);
            if (!url.username && !url.password) return url.href;
        } catch {
            return undefined;
        }
    }

    private activeHtmlViewer() {
        const dialog = this.htmlViewer;
        if (!dialog || this.context.threadManager.clock.microseconds < dialog.transition) return dialog;
        if (dialog.status === DialogStepEnum.INIT) dialog.status = DialogStepEnum.PROCESSING;
        if (dialog.status === DialogStepEnum.SHUTDOWN) this.htmlViewer = undefined;
        return this.htmlViewer;
    }

    @nativeFunction(0xBDA7D894, 150)
    @U32 sceUtilityHtmlViewerGetStatus() {
        if (!this.htmlViewerStarted) return SceKernelErrors.ERROR_UTILITY_WRONG_TYPE;
        return this.activeHtmlViewer()?.status ?? DialogStepEnum.NONE;
    }

    @nativeFunction(0x05AFB9E4, 150)
    @U32 sceUtilityHtmlViewerUpdate(@I32 _animationSpeed: number) {
        if (!this.htmlViewerStarted) return SceKernelErrors.ERROR_UTILITY_WRONG_TYPE;
        const dialog = this.activeHtmlViewer();
        if (dialog?.status !== DialogStepEnum.PROCESSING) return SceKernelErrors.ERROR_UTILITY_INVALID_STATUS;
        const {controller, showSystemMessage} = this.context;
        if (!showSystemMessage) {
            const buttons = controller.data.buttons;
            if (buttons & ~dialog.previousButtons & PspCtrlButtons.circle) this.finishHtmlViewer(dialog);
            dialog.previousButtons = buttons;
            return 0;
        }
        const pending = sceUtility.pendingHtmlViewers;
        if (pending.has(dialog)) return 0;
        pending.add(dialog);
        const complete = (answer: SystemMessageResult) => {
            pending.delete(dialog);
            if (answer !== undefined && this.htmlViewer === dialog && dialog.status === DialogStepEnum.PROCESSING &&
                this.context.threadManager.running !== false) this.finishHtmlViewer(dialog);
        };
        const spanish = dialog.language === PspLanguages.SPANISH;
        const message = dialog.url
            ? [spanish ? 'El juego quiere abrir una página web.' : 'The game wants to open a web page.', dialog.url].join('\n\n')
            : (spanish ? 'El juego no proporcionó una dirección web válida.' : 'The game gave no valid web address.');
        try {
            const response = showSystemMessage(message, {language: dialog.language, swapButtons: false, browser: {url: dialog.url}});
            if (response instanceof Promise) void response.then(complete, () => complete(undefined));
            else complete(response);
        } catch {
            complete(undefined);
        }
        return 0;
    }

    private finishHtmlViewer(dialog: HtmlViewerDialog) {
        dialog.pointer.sliceFrom(0x1c).writeUInt32(0);
        dialog.status = DialogStepEnum.SUCCESS;
        this.context.threadManager.eventOcurred();
    }

    @nativeFunction(0xF5CE1134, 150)
    @U32 sceUtilityHtmlViewerShutdownStart() {
        if (!this.htmlViewerStarted) return SceKernelErrors.ERROR_UTILITY_WRONG_TYPE;
        const dialog = this.activeHtmlViewer();
        if (dialog?.status !== DialogStepEnum.SUCCESS) return SceKernelErrors.ERROR_UTILITY_INVALID_STATUS;
        dialog.workspace.deallocate();
        dialog.status = DialogStepEnum.SHUTDOWN;
        dialog.transition = this.context.threadManager.clock.microseconds + 40000;
        return 0;
    }

    @nativeFunction(0x50C4CD57, 150)
    @U32 sceUtilitySavedataInitStart(@PTR pointer: Stream | null) {
        if (this.dialogBusy) return SceKernelErrors.ERROR_UTILITY_INVALID_STATUS;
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
        this.dialogType = DialogType.Savedata;
        this.savedata = dialog;
        this.context.threadManager.clock.schedule(100000, sceUtility.savedataReady({utility: this, dialog}));
        return 0;
    }

    @nativeFunction(0xD4B95FFB, 150)
    @U32 sceUtilitySavedataUpdate(@I32 _animationSpeed: number, @THREAD thread: Thread) {
        if (this.dialogType !== DialogType.Savedata) return SceKernelErrors.ERROR_UTILITY_WRONG_TYPE;
        const dialog = this.savedata;
        if (!dialog || dialog.status !== DialogStepEnum.PROCESSING || dialog.updating) {
            return SceKernelErrors.ERROR_UTILITY_INVALID_STATUS;
        }
        const insideInterrupt = thread.state.insideInterrupt;
        if (!insideInterrupt && (!thread.state.IC || !thread.manager.dispatchEnabled)) {
            return SceKernelErrors.ERROR_KERNEL_WAIT_CAN_NOT_WAIT;
        }

        if (dialog.pickerResult !== undefined) return this.completeSavedata(dialog, dialog.pickerResult);
        const mode = dialog.params.mode;
        if ((mode === PspUtilitySavedataMode.ListLoad || mode === PspUtilitySavedataMode.ListSave) && this.context.showSystemMessage) {
            const pending = sceUtility.pendingPickers;
            if (!pending.has(dialog)) {
                pending.add(dialog);
                void this.finishSavedataUpdate(dialog, true).finally(() => pending.delete(dialog));
            }
            return 0;
        }
        dialog.updating = true;
        // Games can start a savedata update in a VBlank handler without waiting for I/O there.
        const update = this.finishSavedataUpdate(dialog);
        return insideInterrupt ? 0 : update;
    }

    private async finishSavedataUpdate(dialog: SavedataDialog, deferPickerResult = false) {
        const result = await this.runSavedata(dialog.params).catch(error => {
            console.error('Savedata update failed', error);
            return SceKernelErrors.ERROR_SAVEDATA_RW_ACCESS_ERROR;
        });
        if (result === undefined || dialog !== this.savedata) return 0;
        // The browser can answer between a PROCESSING poll and its matching
        // Update. Publish completion at the next guest call so that Update
        // can still succeed, even if the game waited for a vblank first.
        if (deferPickerResult) {
            dialog.pickerResult = result;
            return 0;
        }
        return this.completeSavedata(dialog, result);
    }

    private completeSavedata(dialog: SavedataDialog, result: number) {
        dialog.pickerResult = undefined;
        const resultOffset = PspUtilityDialogCommon.struct.offsetOfField('result');
        dialog.pointer.sliceFrom(resultOffset).writeInt32(result);
        const dataSizeOffset = SceUtilitySavedataParam.struct.offsetOfField('dataSize');
        dialog.pointer.sliceFrom(dataSizeOffset).writeUInt32(dialog.params.dataSize);
        const {mode} = dialog.params;
        const loaded = mode === PspUtilitySavedataMode.Autoload || mode === PspUtilitySavedataMode.Load ||
            mode === PspUtilitySavedataMode.ListLoad || mode === PspUtilitySavedataMode.ReadSecure;
        if (result === 0 && loaded) {
            const sizeOffset = PspUtilitySavedataFileData.struct.offsetOfField('size');
            for (const [field] of savedataMedia) {
                const asset = dialog.params[field];
                if (!asset.bufferPointer) continue;
                const offset = SceUtilitySavedataParam.struct.offsetOfField(field) + sizeOffset;
                dialog.pointer.sliceFrom(offset).writeUInt32(asset.size);
            }
        }
        if (result === 0 && (mode === PspUtilitySavedataMode.ListLoad || mode === PspUtilitySavedataMode.ListSave)) {
            const nameOffset = SceUtilitySavedataParam.struct.offsetOfField('saveName');
            dialog.pointer.sliceFrom(nameOffset).writeStringz(dialog.params.saveName.slice(0, 19));
        }
        // Games inspect bind separately from the result to identify local saves.
        if (result === 0 && (loaded || mode === PspUtilitySavedataMode.Read || mode === PspUtilitySavedataMode.Files)) {
            const bindOffset = SceUtilitySavedataParam.struct.offsetOfField('bind');
            dialog.pointer.sliceFrom(bindOffset).writeUInt32(0x3fd);
        }
        dialog.status = DialogStepEnum.SUCCESS;
        return 0;
    }

    private async runSavedata(params: SceUtilitySavedataParam) {
        if (!this.context.config.memoryStickInserted) {
            const result = this.savedataWithoutMemoryStick(params.mode);
            if (result !== undefined) return result;
        }
        const directory = savedataPath + params.gameName + (params.saveName === '<>' ? '' : params.saveName);
        const fileName = params.fileName;
        switch (params.mode) {
            case PspUtilitySavedataMode.Autoload:
            case PspUtilitySavedataMode.Load:
            case PspUtilitySavedataMode.ReadSecure:
                return this.loadSavedata(params, directory, fileName);
            case PspUtilitySavedataMode.ListLoad:
            case PspUtilitySavedataMode.ListSave:
                return this.listedSavedata(params, directory);
            case PspUtilitySavedataMode.Autosave:
            case PspUtilitySavedataMode.Save:
            case PspUtilitySavedataMode.MakeData:
            case PspUtilitySavedataMode.MakeDataSecure:
                return this.writeSavedata(params, directory);
            case PspUtilitySavedataMode.Sizes:
                return this.writeSavedataSizes(params);
            case PspUtilitySavedataMode.GetSize:
                return this.writeSavedataAvailableSize(params, directory);
            case PspUtilitySavedataMode.List:
                return this.listSavedata(params);
            case PspUtilitySavedataMode.Files:
                return this.listSavedataFiles(params, directory);
            case PspUtilitySavedataMode.Read:
            case PspUtilitySavedataMode.Write:
            case PspUtilitySavedataMode.WriteSecure:
                return this.accessSavedataFile(params, directory);
            case PspUtilitySavedataMode.AutoDelete:
            case PspUtilitySavedataMode.SingleDelete:
            case PspUtilitySavedataMode.DeleteData:
            case PspUtilitySavedataMode.ListDelete:
            case PspUtilitySavedataMode.ListAllDelete:
                return this.deleteSavedataDirectory(params, directory);
            case PspUtilitySavedataMode.Erase:
            case PspUtilitySavedataMode.EraseSecure:
                return this.eraseSavedataFile(params, directory);
            default:
                return SceKernelErrors.ERROR_SAVEDATA_LOAD_BAD_PARAMS;
        }
    }

    private async writeSavedata(params: SceUtilitySavedataParam, directory: string, written?: VfsDirectoryFile[]) {
        const {fileManager: files, memory} = this.context;
        const fileName = params.fileName;
        const mainFileName = fileName.toUpperCase();
        const size = params.dataSize;
        const secure = params.mode !== PspUtilitySavedataMode.MakeData;
        const crypto = secure ? this.savedataCryptSettings(params) : undefined;
        if ((secure && !crypto) || mainFileName === 'PARAM.SFO' || size > params.dataBufSize ||
            (size > 0 && (!memory.isValidAddress(params.dataBufPointer) ||
            memory.availableAfterAddress(params.dataBufPointer) < size))) {
            return SceKernelErrors.ERROR_SAVEDATA_SAVE_BAD_PARAMS;
        }
        try {
            let data = size === 0 ? new ArrayBuffer(0) : memory.readArrayBuffer(params.dataBufPointer, size);
            const encrypted = crypto && fileName.length !== 0 ? encryptSavedata(new Uint8Array(data), crypto.mode, crypto.key) : undefined;
            const sfo = this.createSavedataSfo(params, encrypted?.hash);
            if (encrypted && crypto) {
                data = encrypted.data.buffer as ArrayBuffer;
                const psf = Psf.fromStream(Stream.fromArrayBuffer(sfo));
                signSavedataSfo(new Uint8Array(sfo), psf.entriesByName.SAVEDATA_PARAMS, crypto.mode);
            }
            const entries: VfsDirectoryFile[] = [];
            if (fileName.length !== 0) entries.push({name: fileName, data});
            for (const [field, name] of savedataMedia) {
                const {bufferPointer, bufferSize, size} = params[field];
                if (!bufferPointer || size <= 0 || (bufferSize && size > bufferSize) || name === mainFileName) continue;
                const contents = this.savedataGuestBuffer(bufferPointer, size);
                if (contents) entries.push({name, data: contents.toArrayBuffer()});
            }
            entries.push({name: 'PARAM.SFO', data: sfo});
            await files.writeDirectoryAsync(directory, entries);
            written?.push(...entries);
            return 0;
        } catch {
            return SceKernelErrors.ERROR_SAVEDATA_SAVE_ACCESS_ERROR;
        }
    }

    private async deleteSavedataDirectory(params: SceUtilitySavedataParam, directory: string) {
        const files = this.context.fileManager;
        const listDelete = params.mode === PspUtilitySavedataMode.ListDelete;
        const listAll = params.mode === PspUtilitySavedataMode.ListAllDelete;
        const noData = params.mode === PspUtilitySavedataMode.DeleteData ? SceKernelErrors.ERROR_SAVEDATA_RW_NO_DATA :
            SceKernelErrors.ERROR_SAVEDATA_DELETE_NO_DATA;
        const accessError = params.mode === PspUtilitySavedataMode.DeleteData ? SceKernelErrors.ERROR_SAVEDATA_RW_ACCESS_ERROR :
            SceKernelErrors.ERROR_SAVEDATA_DELETE_ACCESS_ERROR;
        if (!params.gameName) return noData;
        try {
            const stat = await files.getStatAsync(directory);
            if (!stat.isDirectory) return noData;
            if (listDelete || listAll) {
                const show = this.context.showSystemMessage;
                if (show && (await show(`Delete the saved data for ${params.gameName}${params.saveName}?`,
                    {yesNo: true, defaultNo: true, swapButtons: params.base.buttonSwap === ButtonPreference.JAP})) !== true) return 1;
            }
            await files.rmdirAsync(directory, true);
            if (!listDelete && !listAll) return 0;
            const remaining = await files.openDirectoryAsync(savedataPath);
            const prefix = params.gameName.toUpperCase();
            if (remaining.childs.some(entry => entry.isDirectory && entry.name?.toUpperCase().startsWith(prefix))) return 0;
            return listDelete ? noData : 1;
        } catch (error) {
            return error instanceof FileNotFoundError ? (listAll ? 1 : noData) : accessError;
        }
    }

    private async eraseSavedataFile(params: SceUtilitySavedataParam, directory: string) {
        const files = this.context.fileManager;
        if (!params.gameName || params.fileName.toUpperCase() === 'PARAM.SFO') return SceKernelErrors.ERROR_SAVEDATA_RW_BAD_PARAMS;
        try {
            if (!(await files.getStatAsync(directory)).isDirectory) return SceKernelErrors.ERROR_SAVEDATA_RW_NO_DATA;
        } catch (error) {
            return error instanceof FileNotFoundError ? SceKernelErrors.ERROR_SAVEDATA_RW_NO_DATA : SceKernelErrors.ERROR_SAVEDATA_RW_ACCESS_ERROR;
        }
        const sfoPath = directory + '/PARAM.SFO';
        let sfoBytes: ArrayBuffer;
        let sfo: Psf;
        try {
            sfoBytes = await this.readSaveFile(sfoPath);
            sfo = Psf.fromStream(Stream.fromArrayBuffer(sfoBytes));
        } catch {
            return SceKernelErrors.ERROR_SAVEDATA_RW_DATA_BROKEN;
        }
        if (!params.fileName) return 0;
        try {
            const fileList = sfo.entriesByName.SAVEDATA_FILE_LIST;
            const slot = fileList instanceof Stream ? this.savedataFileSlot(fileList, params.fileName) : -1;
            const replacements: VfsFileReplacement[] = [
                {path: directory + '/' + params.fileName, data: null},
            ];
            if (slot >= 0) {
                const updated = (fileList as Stream).toUInt8Array();
                updated.fill(0, slot, slot + 32);
                const signature = sfo.entriesByName.SAVEDATA_PARAMS;
                const flags = signature instanceof Stream && signature.length > 0 ? signature.clone().readUInt8() : 0;
                const encoded = flags ? this.signSecureSavedataSfo(sfo, updated, flags & 0x40 ? 5 : flags & 0x20 ? 3 : 1) :
                    sfo.encodeWith({SAVEDATA_FILE_LIST: {value: updated}});
                replacements.push({path: sfoPath, data: encoded, previous: new Uint8Array(sfoBytes)});
            }
            await files.replaceFilesAsync(replacements);
            return 0;
        } catch (error) {
            return error instanceof FileNotFoundError ? SceKernelErrors.ERROR_SAVEDATA_RW_FILE_NOT_FOUND : SceKernelErrors.ERROR_SAVEDATA_RW_ACCESS_ERROR;
        }
    }

    private async listSavedataFiles(params: SceUtilitySavedataParam, directory: string) {
        const {fileManager: files, memory} = this.context;
        if (!memory.isValidAddress(params.fileListAddr) || memory.availableAfterAddress(params.fileListAddr) < 36) return -1;
        const info = memory.getPointerStream(params.fileListAddr, 36)!;
        const maxima = [info.readUInt32(), info.readUInt32(), info.readUInt32()];
        const countOffset = info.position;
        info.skip(12);
        const addresses = [info.readUInt32(), info.readUInt32(), info.readUInt32()];
        const limits = [99, 8192, this.context.compiledSdkVersion >= 0x02060000 ? 5 : 0xffffffff];
        const entrySize = SavedataFileListEntry.struct.length;
        const capacities = addresses.map((address, index) => memory.isValidAddress(address) ? maxima[index] : 0);
        if (capacities.some((capacity, index) => capacity > limits[index])) return SceKernelErrors.ERROR_SAVEDATA_RW_BAD_PARAMS;
        const entries = await files.openDirectoryAsync(directory).catch(error => {
            if (error instanceof VfsError && error.code === SceKernelErrors.ERROR_ERRNO_FILE_NOT_FOUND) return undefined;
            return null;
        });
        if (entries === undefined) return SceKernelErrors.ERROR_SAVEDATA_RW_NO_DATA;
        if (entries === null) return SceKernelErrors.ERROR_SAVEDATA_RW_ACCESS_ERROR;

        let psf: Psf;
        try { psf = Psf.fromStream(Stream.fromArrayBuffer(await this.readSaveFile(directory + '/PARAM.SFO'))); }
        catch { return SceKernelErrors.ERROR_SAVEDATA_RW_DATA_BROKEN; }
        const crypt = psf.entriesByName.SAVEDATA_PARAMS;
        const encrypted = crypt instanceof Stream && crypt.length > 0 && crypt.clone().readUInt8() !== 0;
        const countsByType = [0, 0, 0];
        for (const stat of entries.childs) {
            if (stat.isDirectory || !stat.name || /[a-z]/.test(stat.name)) continue;
            const type = savedataSystemFiles.has(stat.name) ? 2 : this.savedataFileHash(psf, stat.name) ? 0 : 1;
            const count = countsByType[type];
            if (count >= capacities[type] || memory.availableAfterAddress(addresses[type]) < (count + 1) * entrySize) continue;
            const output = memory.getPointerStream(addresses[type] + count * entrySize, entrySize)!;
            const entry = new SavedataFileListEntry();
            entry.attributes = output.sliceFrom(4).readUInt32();
            entry.size = encrypted && type === 0 ? Math.max(0, stat.size - 16) : stat.size;
            entry.timeCreation = ScePspDateTime.fromDate(stat.timeCreation);
            entry.timeLastAccess = ScePspDateTime.fromDate(stat.timeLastAccess);
            entry.timeLastModification = ScePspDateTime.fromDate(stat.timeLastModification);
            entry.name = stat.name.slice(0, 15);
            SavedataFileListEntry.struct.write(output, entry);
            countsByType[type]++;
        }
        const counts = info.sliceFrom(countOffset);
        for (const count of countsByType) counts.writeUInt32(count);
        return 0;
    }

    private async listedSavedata(params: SceUtilitySavedataParam, directory: string) {
        const {fileManager: files, memory, showSystemMessage} = this.context;
        const saving = params.mode === PspUtilitySavedataMode.ListSave;
        const badParams = saving ? SceKernelErrors.ERROR_SAVEDATA_SAVE_BAD_PARAMS : SceKernelErrors.ERROR_SAVEDATA_LOAD_BAD_PARAMS;
        const candidates: string[] = [];
        if (params.saveNameListPointer) {
            if (!memory.isValidAddress(params.saveNameListPointer)) return badParams;
            const names = memory.getPointerStream(params.saveNameListPointer)!;
            while (true) {
                if (names.available < 20) return badParams;
                const name = names.readString(20).split('\0', 1)[0];
                if (!name) break;
                if (/[\\/:]/.test(name) || name === '.' || name === '..' || (saving && name.length >= 20)) return badParams;
                candidates.push(name);
            }
        }
        if (!candidates.length) {
            if (!showSystemMessage && !saving) return this.loadSavedata(params, directory, params.fileName);
            candidates.push(params.saveName === '<>' ? '' : params.saveName);
        }

        const prefix = params.gameName.toUpperCase();
        if (!prefix) return badParams;
        const root = await files.openDirectoryAsync(savedataPath).catch(error => error instanceof FileNotFoundError ? null : undefined);
        if (root === undefined) return saving ? SceKernelErrors.ERROR_SAVEDATA_SAVE_ACCESS_ERROR : SceKernelErrors.ERROR_SAVEDATA_LOAD_ACCESS_ERROR;
        const saves = new Map<string, string>();
        for (const {name, isDirectory} of root?.childs ?? []) {
            if (isDirectory && name && name.toUpperCase().startsWith(prefix) && name.length < prefix.length + 20) {
                saves.set(name.toUpperCase(), name);
            }
        }
        const entries: SavedataPreview[] = [];
        const sizes = new Map<string, Map<string, number>>();
        for (const candidate of candidates) {
            // Each <> in the game's list picks one directory that has not already been used.
            const match = candidate === '<>' ? saves.values().next().value : saves.get(prefix + candidate.toUpperCase());
            if (!match) {
                if (saving && candidate !== '<>' && !entries.some(entry => entry.name.toUpperCase() === candidate.toUpperCase())) {
                    entries.push({name: candidate, empty: true, title: '', saveTitle: '', detail: '', modified: 0, size: 0, broken: false});
                }
                continue;
            }
            saves.delete(match.toUpperCase());
            const name = match.slice(prefix.length);
            if (showSystemMessage || saving) {
                const fileSizes = new Map<string, number>();
                entries.push(await this.savedataPreview(savedataPath + match, name, fileSizes));
                sizes.set(name, fileSizes);
            } else {
                const result = await this.loadSavedata(params, savedataPath + match, params.fileName);
                if (result === 0) params.saveName = name;
                if (result !== SceKernelErrors.ERROR_SAVEDATA_LOAD_NO_DATA) return result;
            }
        }
        let selected = this.savedataFocus(params, entries);
        const write = (entry: SavedataPreview, written?: VfsDirectoryFile[]) => {
            params.saveName = entry.name;
            return this.writeSavedata(params, savedataPath + params.gameName + entry.name, written);
        };
        if (!showSystemMessage) {
            if (!saving) return SceKernelErrors.ERROR_SAVEDATA_LOAD_NO_DATA;
            // Headless callers cannot confirm an overwrite.
            const empty = entries[selected]?.empty ? entries[selected] : entries.find(entry => entry.empty);
            return empty ? write(empty) : 1;
        }
        const {dateFormat, use12HourClock} = this.context.config;
        const buttons = {language: params.base.language, swapButtons: params.base.buttonSwap === ButtonPreference.JAP};
        const show = (phase: SavedataPicker['phase']) => showSystemMessage('', {
            ...buttons,
            savedata: {phase, saving, entries: phase === 'list' ? entries : [entries[selected]], selected: phase === 'list' ? selected : 0,
                dateFormat, use12HourClock},
        });
        if (saving && !entries.length) return badParams;
        while (true) {
            const answer = await show('list');
            if (answer === undefined) return;
            if (!entries.length) return SceKernelErrors.ERROR_SAVEDATA_LOAD_NO_DATA;
            selected = entries.findIndex(entry => entry.name === answer);
            if (selected < 0) return 1; // SCE_UTILITY_DIALOG_RESULT_CANCEL
            const entry = entries[selected];
            if (saving) {
                if (!entry.empty) {
                    const confirm = await showSystemMessage(entry.saveTitle || entry.title || entry.name,
                        {...buttons, yesNo: true, defaultNo: true, overwriteSavedata: true});
                    if (confirm === undefined) return;
                    if (confirm !== true) continue;
                }
                const written: VfsDirectoryFile[] = [];
                const result = await write(entry, written);
                if (result === 0) {
                    // The picker already knows the untouched files. Re-reading
                    // the folder here would block confirmation on a cloud list.
                    const fileSizes = sizes.get(entry.name) ?? new Map<string, number>();
                    const saved = {...entry, empty: false, modified: Date.now()};
                    for (const {name, data} of written) {
                        fileSizes.set(name.toUpperCase(), data.byteLength);
                        if (name.toUpperCase() === 'ICON0.PNG') saved.icon = data.byteLength <= 1024 * 1024 ? new Uint8Array(data) : undefined;
                        if (name === 'PARAM.SFO') this.readPreviewFields(saved, data);
                    }
                    saved.size = Array.from(fileSizes.values()).reduce((sum, size) => sum + size, 0);
                    entries[selected] = saved;
                }
                if (await show(result === 0 ? 'saved' : 'failed') === undefined) return;
                return result;
            }
            const result = await this.loadSavedata(params, savedataPath + params.gameName + entry.name, params.fileName);
            if (result === 0) {
                params.saveName = entry.name;
                if (await show('loaded') === undefined) return;
                return 0;
            }
            if (await show('failed') === undefined) return;
        }
    }

    private readPreviewFields(preview: SavedataPreview, sfo: ArrayBuffer) {
        const fields = Psf.fromStream(Stream.fromArrayBuffer(sfo)).entriesByName;
        const text = (key: string) => typeof fields[key] === 'string' ? fields[key] : '';
        preview.title = text('TITLE');
        preview.saveTitle = text('SAVEDATA_TITLE');
        preview.detail = text('SAVEDATA_DETAIL');
        preview.broken = false;
    }

    private async savedataPreview(directory: string, name: string, sizes: Map<string, number>): Promise<SavedataPreview> {
        const preview: SavedataPreview = {name, title: '', saveTitle: '', detail: '', modified: 0, size: 0, broken: true};
        const listing = await this.context.fileManager.openDirectoryAsync(directory).catch(() => undefined);
        const files = listing?.childs.filter(file => !file.isDirectory) ?? [];
        for (const file of files) if (file.name) sizes.set(file.name.toUpperCase(), file.size);
        const sfo = files.find(file => file.name?.toUpperCase() === 'PARAM.SFO');
        preview.size = files.reduce((total, file) => total + file.size, 0);
        preview.modified = (sfo ?? files[0])?.timeLastModification.getTime() ?? 0;
        if (sfo && sfo.size <= 1024 * 1024) {
            try {
                this.readPreviewFields(preview, await this.readSaveFile(directory + '/PARAM.SFO'));
            } catch { /* Leave damaged entries visible and selectable. */ }
        }
        const icon = files.find(file => file.name?.toUpperCase() === 'ICON0.PNG');
        if (icon && icon.size > 0 && icon.size <= 1024 * 1024) {
            const data = await this.readSaveFile(directory + '/ICON0.PNG').catch(() => undefined);
            if (data) preview.icon = new Uint8Array(data);
        }
        return preview;
    }

    private savedataFocus(params: SceUtilitySavedataParam, entries: SavedataPreview[]) {
        const focus = params.focus;
        let selected = 0;
        if (focus === PspUtilitySavedataFocus.Name) {
            return Math.max(0, entries.findIndex(entry => entry.name === params.saveName));
        }
        if (focus === PspUtilitySavedataFocus.LastList) return Math.max(0, entries.length - 1);
        for (let i = 0; i < entries.length; i++) {
            const entry = entries[i];
            if (entry.size === 0) {
                if (focus === PspUtilitySavedataFocus.FirstEmpty) return i;
                if (focus === PspUtilitySavedataFocus.LastEmpty) selected = i;
            } else {
                if (focus === PspUtilitySavedataFocus.FirstData) return i;
                if (focus === PspUtilitySavedataFocus.LastData) selected = i;
                if (focus === PspUtilitySavedataFocus.Latest && (!entries[selected].size || entry.modified > entries[selected].modified)) selected = i;
                if (focus === PspUtilitySavedataFocus.Oldest && (!entries[selected].size || entry.modified < entries[selected].modified)) selected = i;
            }
        }
        return selected;
    }

    private savedataCryptSettings(params: SceUtilitySavedataParam): {mode: SavedataCryptMode, key?: Uint8Array} | undefined {
        if (params.base.size < 1536 || params.secureVersion === 1) return {mode: 1};
        if (params.secureVersion > 3 || !params.key.some(byte => byte !== 0)) return;
        const modernHash = this.context.compiledSdkVersion >= 0x02070000;
        const mode = params.secureVersion === 2 ? 3 : modernHash ? 5 : params.secureVersion === 3 ? 1 : 3;
        return {mode, key: mode === 1 ? undefined : new Uint8Array(params.key)};
    }

    private async loadSavedata(params: SceUtilitySavedataParam, directory: string, fileName: string) {
        const {fileManager: files, memory} = this.context;
        const read = params.mode === PspUtilitySavedataMode.ReadSecure;
        const noData = read ? SceKernelErrors.ERROR_SAVEDATA_RW_NO_DATA : SceKernelErrors.ERROR_SAVEDATA_LOAD_NO_DATA;
        const broken = read ? SceKernelErrors.ERROR_SAVEDATA_RW_DATA_BROKEN : SceKernelErrors.ERROR_SAVEDATA_LOAD_DATA_BROKEN;
        const accessError = read ? SceKernelErrors.ERROR_SAVEDATA_RW_ACCESS_ERROR : SceKernelErrors.ERROR_SAVEDATA_LOAD_ACCESS_ERROR;
        try {
            if (!(await files.getStatAsync(directory)).isDirectory) return noData;
        } catch (error) {
            return error instanceof FileNotFoundError ? noData : accessError;
        }

        // A temporary read error can otherwise prompt the game to replace a valid save.
        const sfoBytes = await this.readSaveFile(directory + '/PARAM.SFO').catch(error =>
            error instanceof FileNotFoundError ? broken : accessError);
        if (typeof sfoBytes === 'number') return sfoBytes;
        let psf: Psf;
        try { psf = Psf.fromStream(Stream.fromArrayBuffer(sfoBytes)); }
        catch { return broken; }
        try {
            let data = fileName ? new Uint8Array(await this.readSaveFile(directory + '/' + fileName)) : new Uint8Array();
            const hash = this.savedataFileHash(psf, fileName);
            if (hash) {
                const crypto = this.savedataCryptSettings(params);
                if (!crypto) return SceKernelErrors.ERROR_SAVEDATA_LOAD_BAD_PARAMS;
                const plaintext = decryptSavedata(data, crypto.mode, hash, crypto.key);
                if (!plaintext) return broken;
                data = plaintext;
            }
            const size = data.length;
            if (size > params.dataBufSize) {
                params.dataSize = 0;
                return broken;
            }
            if (size > 0) {
                if (!memory.isValidAddress(params.dataBufPointer) || memory.availableAfterAddress(params.dataBufPointer) < size) {
                    return SceKernelErrors.ERROR_SAVEDATA_LOAD_BAD_PARAMS;
                }
                memory.writeBytes(params.dataBufPointer, data.slice().buffer as ArrayBuffer);
            }
            params.dataSize = size;
            const mainFileName = fileName.toUpperCase();
            for (const [field, name] of savedataMedia) {
                const asset = params[field];
                if (name === mainFileName || !asset.bufferPointer || asset.bufferSize <= 0 || !memory.isValidAddress(asset.bufferPointer)) continue;
                const capacity = Math.min(asset.bufferSize, memory.availableAfterAddress(asset.bufferPointer));
                const contents = await this.readSaveFile(directory + '/' + name, capacity).catch(() => undefined);
                if (contents) {
                    memory.writeBytes(asset.bufferPointer, contents);
                    asset.size = contents.byteLength;
                }
            }
            return 0;
        } catch (error) {
            if (!(error instanceof FileNotFoundError)) return accessError;
            return read ? SceKernelErrors.ERROR_SAVEDATA_RW_FILE_NOT_FOUND : SceKernelErrors.ERROR_SAVEDATA_LOAD_FILE_NOT_FOUND;
        }
    }

    private savedataFileHash(sfo: Psf, name: string) {
        const list = sfo.entriesByName.SAVEDATA_FILE_LIST;
        if (!(list instanceof Stream) || !name) return;
        const offset = this.savedataFileSlot(list, name);
        if (offset >= 0) return list.sliceWithLength(offset + 13, 16).toUInt8Array();
    }

    private savedataFileSlot(list: Stream, name: string) {
        const fileName = name.toUpperCase();
        for (let offset = 0; offset + 32 <= list.length; offset += 32) {
            if (list.sliceWithLength(offset, 13).readStringz(13).toUpperCase() === fileName) {
                return offset;
            }
        }
        return -1;
    }

    private async listSavedata(params: SceUtilitySavedataParam) {
        const {fileManager: files, memory} = this.context;
        const infoAddress = params.idListAddr;
        if (!memory.isValidAddress(infoAddress) || memory.availableAfterAddress(infoAddress) < 12) return 0;
        const info = memory.getPointerStream(infoAddress, 12)!;
        const limit = info.readUInt32();
        const countOffset = info.position;
        info.skip(4);
        const entriesAddress = info.readUInt32();
        const pattern = params.saveName === '<>' ? '' : params.saveName;
        const suffixPattern = pattern.split(/([*?])/).map(part => part === '*' ? '.*' : part === '?' ? '.' :
            part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('');
        const nameMatches = new RegExp('^' + suffixPattern + '$', 'is');
        const gameName = params.gameName.toUpperCase();
        const entrySize = SavedataIdListEntry.struct.length;
        try {
            const directory = await files.openDirectoryAsync(savedataPath);
            const matches = directory.childs.filter(entry => entry.isDirectory && entry.name && entry.name !== '.' &&
                entry.name !== '..' && entry.name.toUpperCase().startsWith(gameName) &&
                nameMatches.test(entry.name.slice(gameName.length))).slice(0, limit);
            if (matches.length > 0) {
                const size = matches.length * entrySize;
                if (!memory.isValidAddress(entriesAddress) || memory.availableAfterAddress(entriesAddress) < size) return 0;
                const output = Stream.fromSize(size);
                for (const match of matches) {
                    const stat = await files.getStatAsync(savedataPath + match.name + '/PARAM.SFO').catch(error => {
                        if (error instanceof VfsError && error.code === SceKernelErrors.ERROR_ERRNO_FILE_NOT_FOUND) return match;
                        throw error;
                    });
                    const entry = new SavedataIdListEntry();
                    entry.timeCreation = ScePspDateTime.fromDate(stat.timeCreation);
                    entry.timeLastAccess = ScePspDateTime.fromDate(stat.timeLastAccess);
                    entry.timeLastModification = ScePspDateTime.fromDate(stat.timeLastModification);
                    entry.name = match.name!.slice(gameName.length, gameName.length + 20);
                    SavedataIdListEntry.struct.write(output, entry);
                }
                memory.writeBytes(entriesAddress, output.toArrayBuffer());
            }
            info.sliceFrom(countOffset).writeUInt32(matches.length);
            return 0;
        } catch {
            return SceKernelErrors.ERROR_SAVEDATA_RW_ACCESS_ERROR;
        }
    }

    private async accessSavedataFile(params: SceUtilitySavedataParam, directory: string) {
        const {fileManager: files, memory} = this.context;
        const secureWrite = params.mode === PspUtilitySavedataMode.WriteSecure;
        const write = secureWrite || params.mode === PspUtilitySavedataMode.Write;
        const sfoPath = directory + '/PARAM.SFO';
        const filePath = directory + '/' + params.fileName;
        if (params.fileName.toUpperCase() === 'PARAM.SFO') return SceKernelErrors.ERROR_SAVEDATA_RW_BAD_PARAMS;
        try {
            const stat = await files.getStatAsync(directory);
            if (!stat.isDirectory) return SceKernelErrors.ERROR_SAVEDATA_RW_NO_DATA;
        } catch (error) {
            return error instanceof VfsError && error.code === SceKernelErrors.ERROR_ERRNO_FILE_NOT_FOUND ?
                SceKernelErrors.ERROR_SAVEDATA_RW_NO_DATA : SceKernelErrors.ERROR_SAVEDATA_RW_ACCESS_ERROR;
        }

        let sfoBytes: ArrayBuffer;
        let sfo: Psf;
        try {
            sfoBytes = await this.readSaveFile(sfoPath);
            sfo = Psf.fromStream(Stream.fromArrayBuffer(sfoBytes));
        } catch {
            return SceKernelErrors.ERROR_SAVEDATA_RW_DATA_BROKEN;
        }

        try {
            const data = write || !params.fileName ? undefined : await this.readSaveFile(filePath);
            if (!secureWrite && this.savedataFileHash(sfo, params.fileName)) {
                return write ? SceKernelErrors.ERROR_SAVEDATA_RW_BAD_PARAMS : SceKernelErrors.ERROR_SAVEDATA_RW_DATA_BROKEN;
            }
            const size = write ? params.dataSize : Math.min(data?.byteLength ?? 0, params.dataBufSize);
            if (size > params.dataBufSize || (size > 0 && (!memory.isValidAddress(params.dataBufPointer) ||
                memory.availableAfterAddress(params.dataBufPointer) < size))) {
                return SceKernelErrors.ERROR_SAVEDATA_RW_BAD_PARAMS;
            }
            if (write) {
                const previous = new Uint8Array(sfoBytes);
                let updatedSfo = sfoBytes;
                const replacements = [];
                if (params.fileName) {
                    let bytes = size > 0 ? memory.readArrayBuffer(params.dataBufPointer, size) : new ArrayBuffer(0);
                    if (secureWrite) {
                        const crypto = this.savedataCryptSettings(params);
                        if (!crypto || params.fileName.length > 12) return SceKernelErrors.ERROR_SAVEDATA_RW_BAD_PARAMS;
                        const encrypted = encryptSavedata(new Uint8Array(bytes), crypto.mode, crypto.key);
                        const signed = this.updateSecureSavedataSfo(sfo, params.fileName, encrypted.hash, crypto.mode);
                        if (!signed) return SceKernelErrors.ERROR_SAVEDATA_RW_SECURE_FILE_FULL;
                        updatedSfo = signed;
                        bytes = encrypted.data.buffer as ArrayBuffer;
                    }
                    replacements.push({path: filePath, data: bytes});
                }
                replacements.push({path: sfoPath, data: updatedSfo, previous});
                await files.replaceFilesAsync(replacements);
            } else {
                if (size > 0) memory.writeBytes(params.dataBufPointer, data!.slice(0, size));
                params.dataSize = size;
            }
            return 0;
        } catch (error) {
            return error instanceof VfsError && error.code === SceKernelErrors.ERROR_ERRNO_FILE_NOT_FOUND ?
                SceKernelErrors.ERROR_SAVEDATA_RW_FILE_NOT_FOUND : SceKernelErrors.ERROR_SAVEDATA_RW_ACCESS_ERROR;
        }
    }

    private updateSecureSavedataSfo(sfo: Psf, name: string, hash: Uint8Array, mode: SavedataCryptMode) {
        const existingList = sfo.entriesByName.SAVEDATA_FILE_LIST;
        const fileList = new Uint8Array(99 * 32);
        if (existingList instanceof Stream) fileList.set(existingList.toUInt8Array().subarray(0, fileList.length));
        const list = Stream.fromArrayBuffer(fileList.buffer as ArrayBuffer);
        const match = this.savedataFileSlot(list, name);
        const offset = match >= 0 ? match : fileList.findIndex((byte, index) => index % 32 === 0 && byte === 0);
        if (offset < 0) return;
        fileList.fill(0, offset, offset + 32);
        list.sliceFrom(offset).writeString(name);
        fileList.set(hash, offset + 13);
        return this.signSecureSavedataSfo(sfo, fileList, mode);
    }

    private signSecureSavedataSfo(sfo: Psf, fileList: Uint8Array, mode: SavedataCryptMode) {
        const encoded = sfo.encodeWith({SAVEDATA_FILE_LIST: {value: fileList}, SAVEDATA_PARAMS: {value: new Uint8Array(128)}});
        const psf = Psf.fromStream(Stream.fromArrayBuffer(encoded));
        signSavedataSfo(new Uint8Array(encoded), psf.entriesByName.SAVEDATA_PARAMS, mode);
        return encoded;
    }

    private savedataWithoutMemoryStick(mode: PspUtilitySavedataMode) {
        switch (mode) {
            case PspUtilitySavedataMode.Autoload: return SceKernelErrors.ERROR_SAVEDATA_LOAD_NO_MEMSTICK;
            case PspUtilitySavedataMode.Autosave: return SceKernelErrors.ERROR_SAVEDATA_SAVE_NO_MEMSTICK;
            case PspUtilitySavedataMode.AutoDelete: return SceKernelErrors.ERROR_SAVEDATA_DELETE_NO_MEMSTICK;
            case PspUtilitySavedataMode.Sizes: return SceKernelErrors.ERROR_SAVEDATA_SIZES_NO_MEMSTICK;
            case PspUtilitySavedataMode.List:
            case PspUtilitySavedataMode.Files:
            case PspUtilitySavedataMode.MakeData:
            case PspUtilitySavedataMode.MakeDataSecure:
            case PspUtilitySavedataMode.Read:
            case PspUtilitySavedataMode.ReadSecure:
            case PspUtilitySavedataMode.Write:
            case PspUtilitySavedataMode.WriteSecure:
            case PspUtilitySavedataMode.Erase:
            case PspUtilitySavedataMode.EraseSecure:
            case PspUtilitySavedataMode.DeleteData:
            case PspUtilitySavedataMode.GetSize:
                return SceKernelErrors.ERROR_SAVEDATA_RW_NO_MEMSTICK;
            default: return undefined;
        }
    }

    private createSavedataSfo(params: SceUtilitySavedataParam, hash?: Uint8Array) {
        const fileList = new Uint8Array(99 * 32);
        if (hash) {
            Stream.fromArrayBuffer(fileList.buffer as ArrayBuffer).writeString(params.fileName.slice(0, 12));
            fileList.set(hash, 13);
        }
        return Psf.encode({
            CATEGORY: {value: 'MS', capacity: 4},
            PARENTAL_LEVEL: {value: params.sfoParam.parentalLevel},
            SAVEDATA_DETAIL: {value: params.sfoParam.detail, encodedText: true, capacity: 1024},
            SAVEDATA_DIRECTORY: {value: params.gameName + params.saveName, capacity: 64},
            SAVEDATA_FILE_LIST: {value: fileList},
            SAVEDATA_PARAMS: {value: new Uint8Array(128)},
            SAVEDATA_TITLE: {value: params.sfoParam.savedataTitle, encodedText: true, capacity: 128},
            TITLE: {value: params.sfoParam.title, encodedText: true, capacity: 128},
        });
    }

    private async readSaveFile(path: string, limit = Infinity) {
        const file = await this.context.fileManager.openAsync(path, FileOpenFlags.Read, 0o777);
        try { return await file.entry.readChunkAsync(0, Math.min(file.entry.size, limit)); }
        finally { file.close(); }
    }

    private savedataSpaceText(bytes: number, round = Math.floor) {
        for (const unit of ['B', 'KB', 'MB', 'GB']) {
            if (bytes < 1024) return `${bytes} ${unit}`;
            bytes = round(bytes / 1024);
        }
        return `${bytes} TB`;
    }

    private savedataGuestBuffer(address: number, size: number) {
        const memory = this.context.memory;
        if (memory.isValidAddress(address) && memory.availableAfterAddress(address) >= size) {
            return memory.getPointerStream(address, size)!;
        }
    }

    private writeSavedataFreeSpace(output: Stream) {
        const bytes = this.context.config.memoryStickFreeBytes;
        const free = new SizeFreeInfo();
        free.sectorSize = memoryStickClusterBytes;
        free.freeSectors = Math.floor(bytes / memoryStickClusterBytes);
        free.freeKb = Math.floor(bytes / 1024);
        free.freeKbString = this.savedataSpaceText(bytes);
        SizeFreeInfo.struct.write(output, free);
    }

    private writeSavedataUsedSpace(output: Stream, clusters: number) {
        const bytes = clusters * memoryStickClusterBytes;
        const used = new SizeRequiredSpaceInfo();
        used.requiredSpaceSectors = clusters;
        used.requiredSpaceKb = used.requiredSpace32KB = bytes / 1024;
        used.requiredSpaceString = used.requiredSpace32KBString = clusters > 0 ? this.savedataSpaceText(bytes, Math.ceil) : '';
        SizeRequiredSpaceInfo.struct.write(output, used);
    }

    private async writeSavedataSizes(params: SceUtilitySavedataParam) {
        const {fileManager: files} = this.context;
        const usedInfoSize = SizeRequiredSpaceInfo.struct.length;
        let result = 0;
        if (params.msFreeAddr) {
            const free = this.savedataGuestBuffer(params.msFreeAddr, SizeFreeInfo.struct.length);
            if (!free) return SceKernelErrors.ERROR_SAVEDATA_SIZES_BAD_PARAMS;
            this.writeSavedataFreeSpace(free);
        }
        if (params.msDataAddr) {
            const existing = this.savedataGuestBuffer(params.msDataAddr, 36 + usedInfoSize);
            if (!existing) return SceKernelErrors.ERROR_SAVEDATA_SIZES_BAD_PARAMS;
            const gameName = existing.sliceWithLength(0, 16).readStringz(16);
            const saveName = existing.sliceWithLength(16, 20).readStringz(20);
            if (!gameName || [gameName, saveName].some(name => /[\\/:]/.test(name) || name === '.' || name === '..')) {
                return SceKernelErrors.ERROR_SAVEDATA_SIZES_BAD_PARAMS;
            }
            let clusters = 0;
            try {
                const directory = await files.openDirectoryAsync(savedataPath + gameName + (saveName === '<>' ? '' : saveName));
                // The directory itself uses a cluster, with the dot entries inside the same record.
                clusters = 1 + directory.childs.reduce((sum, file) => sum + (file.name === '.' || file.name === '..' ? 0 :
                    file.isDirectory ? 1 : Math.ceil(file.size / memoryStickClusterBytes)), 0);
            } catch (error) {
                result = error instanceof FileNotFoundError ? SceKernelErrors.ERROR_SAVEDATA_SIZES_NO_DATA :
                    SceKernelErrors.ERROR_SAVEDATA_SIZES_ACCESS_ERROR;
            }
            this.writeSavedataUsedSpace(existing.sliceFrom(36), clusters);
        }
        if (params.utilityDataAddr) {
            const required = this.savedataGuestBuffer(params.utilityDataAddr, usedInfoSize);
            if (!required) return SceKernelErrors.ERROR_SAVEDATA_SIZES_BAD_PARAMS;
            const contentSizes = [params.fileName.length !== 0 ? params.dataSize + 16 : 0, params.icon0FileData.size,
                params.icon1FileData.size, params.pic1FileData.size, params.snd0FileData.size];
            const clusters = contentSizes.reduce((sum, size) => sum + Math.ceil(Math.max(0, size) / memoryStickClusterBytes), 2);
            this.writeSavedataUsedSpace(required, clusters);
        }
        return result;
    }

    private async writeSavedataAvailableSize(params: SceUtilitySavedataParam, directory: string) {
        const info = this.savedataGuestBuffer(params.sizeAddr, 60);
        if (!info) return SceKernelErrors.ERROR_SAVEDATA_RW_BAD_PARAMS;
        const counts = [info.readInt32(), info.readInt32()];
        const addresses = [info.readUInt32(), info.readUInt32()];
        const entries = [];
        for (let type = 0; type < counts.length; type++) {
            const count = counts[type];
            if (count < 0) return SceKernelErrors.ERROR_SAVEDATA_RW_BAD_PARAMS;
            if (count === 0) continue;
            const input = this.savedataGuestBuffer(addresses[type], count * 24);
            if (!input) return SceKernelErrors.ERROR_SAVEDATA_RW_BAD_PARAMS;
            for (let index = 0; index < count; index++) {
                const low = input.readUInt32();
                const size = input.readUInt32() * 0x100000000 + low + (type === 0 ? 16 : 0);
                const name = input.readString(16).split('\0', 1)[0].toUpperCase();
                if (!Number.isSafeInteger(size)) return SceKernelErrors.ERROR_SAVEDATA_RW_BAD_PARAMS;
                entries.push({name, size});
            }
        }
        const plannedBytes = entries.reduce((sum, file) => sum + file.size, 0);
        if (!Number.isSafeInteger(plannedBytes)) return SceKernelErrors.ERROR_SAVEDATA_RW_BAD_PARAMS;
        let overwrittenBytes = 0;
        let result = 0;
        try {
            const current = await this.context.fileManager.openDirectoryAsync(directory);
            const sizes = new Map(current.childs.filter(file => !file.isDirectory && file.name)
                .map(file => [file.name!.toUpperCase(), file.size]));
            for (const entry of entries) {
                overwrittenBytes += sizes.get(entry.name) ?? 0;
                sizes.delete(entry.name);
            }
        } catch (error) {
            result = error instanceof FileNotFoundError ? SceKernelErrors.ERROR_SAVEDATA_RW_NO_DATA :
                SceKernelErrors.ERROR_SAVEDATA_RW_ACCESS_ERROR;
        }
        this.writeSavedataFreeSpace(info.sliceFrom(16));
        const freeBytes = this.context.config.memoryStickFreeBytes;
        const needed = Math.max(0, plannedBytes - overwrittenBytes - freeBytes);
        const noOverwrite = info.sliceWithLength(36, 12);
        const overwrite = info.sliceWithLength(48, 12);
        if (needed === 0) {
            noOverwrite.writeUInt32(0);
            overwrite.writeUInt32(0);
        } else {
            const withoutOverwrite = plannedBytes - freeBytes;
            noOverwrite.writeUInt32(Math.min(0xffffffff, Math.ceil(withoutOverwrite / 1024)));
            noOverwrite.writeStringz(this.savedataSpaceText(withoutOverwrite, Math.ceil).slice(0, 7));
            overwrite.writeUInt32(Math.min(0xffffffff, Math.ceil(needed / 1024)));
            overwrite.writeStringz(this.savedataSpaceText(needed, Math.ceil).slice(0, 7));
        }
        return result;
    }

    @nativeFunction(0x9790B33C, 150)
    @U32 sceUtilitySavedataShutdownStart(@THREAD caller: Thread) {
        if (this.dialogType !== DialogType.Savedata) return SceKernelErrors.ERROR_UTILITY_WRONG_TYPE;
        const dialog = this.savedata;
        if (!dialog || dialog.status !== DialogStepEnum.SUCCESS) return SceKernelErrors.ERROR_UTILITY_INVALID_STATUS;

        const finalPriority = 0x20;
        const access = dialog.params.base.accessThread;
        const graphics = dialog.params.base.graphicsThread;
        const accessPriority = access >= 8 && access <= 0x77 ? access : finalPriority;
        const graphicsPriority = graphics >= 8 && graphics <= 0x77 ? graphics : accessPriority;
        const manager = caller.manager;
        let worker: Thread;
        try {
            worker = manager.create('SceUtilityShutdown', 0, accessPriority, 0x200, PspThreadAttributes.Kernel, manager.memoryManager.kernelPartition);
        } catch (error) {
            if (error instanceof OutOfMemoryError) return SceKernelErrors.ERROR_KERNEL_NO_MEMORY;
            throw error;
        }

        dialog.status = DialogStepEnum.SHUTDOWN;
        worker.kernelEntry = sceUtility.savedataShutdown({utility: this, dialog, worker,
            priorities: [graphicsPriority, accessPriority], finalPriority, phase: 0});
        worker.start();
        return caller.rescheduleAfterWake(worker.priority < caller.priority);
    }

    @nativeFunction(0x8874DBE0, 150)
    @U32 sceUtilitySavedataGetStatus() {
        if (this.dialogType !== DialogType.Savedata) return SceKernelErrors.ERROR_UTILITY_WRONG_TYPE;
        const dialog = this.savedata;
        if (dialog?.pickerResult !== undefined) this.completeSavedata(dialog, dialog.pickerResult);
        return dialog?.status ?? DialogStepEnum.NONE;
    }

    @nativeFunction(0x2AD8E239, 150)
    @U32 sceUtilityMsgDialogInitStart(@PTR pointer: Stream | null, @THREAD caller: Thread) {
        if (this.dialogBusy) return SceKernelErrors.ERROR_UTILITY_INVALID_STATUS;
        if (!pointer || pointer.available < 4) return SceKernelErrors.ERROR_UTILITY_INVALID_PARAM_ADDR;
        const size = pointer.clone().readUInt32();
        if (size !== 572 && size !== 580 && size !== 708) return SceKernelErrors.ERROR_UTILITY_INVALID_PARAM_SIZE;
        if (size > pointer.available) return SceKernelErrors.ERROR_UTILITY_INVALID_PARAM_ADDR;

        const copy = Stream.fromSize(PspUtilityMsgDialogParams.struct.length);
        copy.writeBytes(pointer.clone().readBytes(Math.min(copy.length, size)));
        copy.position = 0;
        const params = PspUtilityMsgDialogParams.struct.read(copy);
        const result = this.checkMessageOptions(params, size);
        const dialog: MessageDialog = {params, pointer, result, status: DialogStepEnum.INIT, updates: 0, aborted: false};
        this.dialogType = DialogType.Message;
        this.message = dialog;
        const manager = caller.manager;
        const finish = sceUtility.messageReady({utility: this, dialog});
        // Flash and dialog resources take about 33 VBlanks to prepare, with a longer
        // handoff when the CPU stays busy while the caller waits.
        manager.clock.schedule(550000, sceUtility.prepareMessage({caller, finish}));
        return 0;
    }

    private checkMessageOptions(params: PspUtilityMsgDialogParams, size: number) {
        const {options, mode, errorValue} = params;
        if (mode === PspUtilityMsgDialogMode.Error && errorValue >= 0) return SceKernelErrors.ERROR_UTILITY_MSGDIALOG_INVALID_ERROR_CODE;
        if (size === 580 && mode === PspUtilityMsgDialogMode.Text && (options & ~MessageOption.V2TextSupported)) {
            return SceKernelErrors.ERROR_UTILITY_MSGDIALOG_BAD_OPTION;
        }
        if (size === 708 && ((options & ~MessageOption.V3Supported) || ((options & MessageOption.DefaultNo) && !(options & MessageOption.YesNo)))) {
            return SceKernelErrors.ERROR_UTILITY_MSGDIALOG_BAD_OPTION;
        }
        return 0;
    }

    @nativeFunction(0x9A1C91D7, 150)
    @U32 sceUtilityMsgDialogGetStatus() {
        if (this.dialogType !== DialogType.Message) return SceKernelErrors.ERROR_UTILITY_WRONG_TYPE;
        return this.message?.status ?? DialogStepEnum.NONE;
    }

    @nativeFunction(0x95FC253B, 150)
    @U32 sceUtilityMsgDialogUpdate(@I32 _animationSpeed: number, @THREAD thread: Thread) {
        if (this.dialogType !== DialogType.Message) return SceKernelErrors.ERROR_UTILITY_WRONG_TYPE;
        const dialog = this.message;
        if (!dialog || dialog.status !== DialogStepEnum.PROCESSING) return SceKernelErrors.ERROR_UTILITY_INVALID_STATUS;
        dialog.updates++;
        const resultOffset = PspUtilityMsgDialogParams.struct.offsetOfField('result');
        // The opening animation delays abort and error completion. Games normally update once per VBlank.
        if (dialog.result) {
            if (dialog.updates >= 9) {
                dialog.pointer.sliceFrom(resultOffset).writeInt32(dialog.result);
                dialog.status = DialogStepEnum.SUCCESS;
            }
        } else {
            dialog.pointer.sliceFrom(resultOffset).writeInt32(0);
            if (dialog.aborted) {
                if (dialog.updates >= 8) dialog.status = DialogStepEnum.SUCCESS;
            } else {
                if (dialog.button === undefined && this.context.showSystemMessage) this.acknowledgeMessage(dialog, this.context.showSystemMessage);
                // A game can poll RUNNING just before the host receives input. Its next Update still has to succeed.
                if (dialog.button !== undefined) {
                    if (dialog.params.base.size >= 580) {
                        dialog.pointer.sliceFrom(PspUtilityMsgDialogParams.struct.offsetOfField('buttonPressed')).writeInt32(dialog.button);
                    }
                    dialog.status = DialogStepEnum.SUCCESS;
                }
            }
        }
        return this.delayUtilityCall(thread, 800, 0);
    }

    private acknowledgeMessage(dialog: MessageDialog, show: NonNullable<EmulatorContext['showSystemMessage']>) {
        const pending = sceUtility.pendingMessages;
        if (pending.has(dialog)) return;
        const request = new AbortController();
        pending.set(dialog, request);
        const {params} = dialog;
        const text = params.mode === PspUtilityMsgDialogMode.Error ? `PSP error 0x${(params.errorValue >>> 0).toString(16)}` : params.message;
        const yesNo = (params.options & MessageOption.YesNo) !== 0 && (params.base.size === 708 || params.mode === PspUtilityMsgDialogMode.Text);
        const complete = (answer: SystemMessageResult) => {
            if (pending.get(dialog) !== request) return;
            pending.delete(dialog);
            if (answer === undefined || dialog !== this.message || dialog.aborted ||
                dialog.status !== DialogStepEnum.PROCESSING || this.context.threadManager.running === false) return;
            let button = params.base.size === 708 ? MessageButton.Back : MessageButton.None;
            if (yesNo) button = answer === null ? MessageButton.Back : answer ? MessageButton.Yes : MessageButton.No;
            else if (answer && params.base.size === 708 && (params.options & MessageOption.Ok)) button = MessageButton.Yes;
            dialog.button = button;
            this.context.threadManager.eventOcurred?.();
        };
        const response = show(text, {
            yesNo, language: params.base.language, defaultNo: (params.options & MessageOption.DefaultNo) !== 0,
            canCancel: (params.options & MessageOption.NoCancel) === 0,
            swapButtons: params.base.buttonSwap === ButtonPreference.JAP,
            signal: request.signal,
        });
        if (response instanceof Promise) void response.then(complete, () => complete(null));
        else complete(response);
    }

    @nativeFunction(0x4928BD96, 150)
    @U32 sceUtilityMsgDialogAbort() {
        if (this.dialogType !== DialogType.Message) return SceKernelErrors.ERROR_UTILITY_WRONG_TYPE;
        if (this.message?.status !== DialogStepEnum.PROCESSING) return SceKernelErrors.ERROR_UTILITY_INVALID_STATUS;
        this.message.aborted = true;
        sceUtility.pendingMessages.get(this.message)?.abort();
        return 0;
    }

    @nativeFunction(0x67AF3428, 150)
    @U32 sceUtilityMsgDialogShutdownStart(@THREAD caller: Thread) {
        if (this.dialogType !== DialogType.Message) return SceKernelErrors.ERROR_UTILITY_WRONG_TYPE;
        const dialog = this.message;
        if (!dialog || dialog.status !== DialogStepEnum.SUCCESS) return SceKernelErrors.ERROR_UTILITY_INVALID_STATUS;
        const manager = caller.manager;
        const priority = dialog.params.base.graphicsThread;
        const workerPriority = priority >= 8 && priority <= 0x77 ? priority : caller.priority;
        let worker: Thread;
        try {
            worker = manager.create('SceMsgDialogShutdown', 0, workerPriority, 0x200, PspThreadAttributes.Kernel, manager.memoryManager.kernelPartition);
        } catch (error) {
            if (error instanceof OutOfMemoryError) return SceKernelErrors.ERROR_KERNEL_NO_MEMORY;
            throw error;
        }

        dialog.status = DialogStepEnum.SHUTDOWN;
        const deadline = manager.clock.microseconds + 26000;
        // Shutdown combines CPU work at the dialog's priority with a wait for system resources.
        worker.kernelEntry = sceUtility.messageShutdown({worker, deadline,
            finish: sceUtility.messageEnded({utility: this, dialog}), started: false});
        worker.start();
        return caller.rescheduleAfterWake(worker.priority < caller.priority);
    }

	@nativeFunction(0x1579A159, 150)
    @U32 sceUtilityLoadNetModule(@U32 id: number, @THREAD thread: Thread) {
		if (id < 1 || id > 7) return SceKernelErrors.ERROR_NET_MODULE_BAD_ID;
		const module = PspModule.PSP_MODULE_NET_COMMON + id - 1;
		const duration = [51400, 151100, 216800][id - 1] ?? 25000;
		return this.delayUtilityCall(thread, duration, this.loadModule(module, 'net'));
	}

	@nativeFunction(0x64D50C56, 150)
    @U32 sceUtilityUnloadNetModule(@U32 id: number, @THREAD thread: Thread) {
		if (id < 1 || id > 7) return SceKernelErrors.ERROR_NET_MODULE_BAD_ID;
		return this.delayUtilityCall(thread, 400, this.unloadModule(PspModule.PSP_MODULE_NET_COMMON + id - 1, 'net'));
	}

	@nativeFunction(0x0D5BC6D2, 270)
	@U32 sceUtilityLoadUsbModule(@U32 id: number, @THREAD thread: Thread) {
		// The legacy API uses its own IDs, including an accessory module at ID 2.
		if (id < 1 || id > 5) return SceKernelErrors.ERROR_NET_MODULE_BAD_ID;
		if (this.loadedUsbModules.has(id)) return SceKernelErrors.ERROR_NET_MODULE_ALREADY_LOADED;
		this.loadedUsbModules.add(id);
		this.updateUsbDriverRegistry(id, true);
		return this.delayUtilityCall(thread, 25000, 0);
	}

	@nativeFunction(0xF64910F0, 270)
	@U32 sceUtilityUnloadUsbModule(@U32 id: number) {
		if (id < 1 || id > 5) return SceKernelErrors.ERROR_NET_MODULE_BAD_ID;
		if (!this.loadedUsbModules.delete(id)) return SceKernelErrors.ERROR_NET_MODULE_NOT_LOADED;
		this.updateUsbDriverRegistry(id, true);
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

	@nativeFunction(0x45C18506, 150)
	@U32 sceUtilitySetSystemParamInt(@I32 id: PSP_SYSTEMPARAM_ID, @I32 value: number) {
		const config = this.context.config;
		switch (id) {
			case PSP_SYSTEMPARAM_ID.INT_ADHOC_CHANNEL:
				if (value !== 0 && value !== 1 && value !== 6 && value !== 11) return SceKernelErrors.ERROR_UTILITY_INVALID_ADHOC_CHANNEL;
				config.adhocChannel = value;
				return 0;
			case PSP_SYSTEMPARAM_ID.INT_WLAN_POWERSAVE:
				config.wlanPowerSave = value !== 0;
				return 0;
			default:
				return SceKernelErrors.ERROR_UTILITY_INVALID_SYSTEM_PARAM_ID;
		}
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

	private netProfile(id: number) {
		if (id >= 0 && id <= 24) return this.context.config.wlanProfile(id);
	}

	private withNetProfile<T>(id: number, action: (profileId: number) => T) {
		return this.context.withWlanProfiles(() => {
			if (id !== 0 || this.netProfile(0)) return action(id);
			return this.registry.withPersistedRegistry(() => action(this.registry.getNetworkLatestId()));
		});
	}

	@nativeFunction(0x5EEE6548, 150)
	@U32 sceUtilityCheckNetParam(@I32 id: number) {
		return this.withNetProfile(id, profileId => this.netProfile(profileId) === undefined ? SceKernelErrors.ERROR_NETPARAM_BAD_NETCONF : 0);
	}

	private netParamValue(profile: WlanProfile, param: NetParam) {
		const option = netParamAuthOptions[param];
		if (option) {
			const configured = profile.authentication?.[option];
			if (configured !== undefined || option !== 'security') return configured ?? 0;
			const security = this.context.config.wlanAccessPoints.find(entry => entry.ssid === profile.ssid)?.security;
			// APCTL uses 2 for WPA. The utility format reserves 2 for 128-bit WEP.
			if (security === 2 || security === 4) return 3;
			if (security === undefined) return 0;
			if (security === 0 || security === 1) return security;
			return undefined;
		}
		switch (param) {
			case NetParam.Version: return 2;
			case NetParam.StaticIp: return Number(profile.ipv4?.manual ?? false);
			case NetParam.ManualDns: return Number(profile.ipv4?.manualDns ?? false);
			case NetParam.StartBrowser: return Number(profile.startBrowser ?? false);
			case NetParam.WifiConfig: return profile.wifiConfig ?? 0;
		}
	}

	private netParamAddress(profile: WlanProfile, id: number, param: NetParam, addressField: ApctlAddressField) {
		const key = netParamIpv4Fields[param];
		const manual = key === 'primaryDns' || key === 'secondaryDns' ? profile.ipv4?.manualDns : profile.ipv4?.manual;
		if (key && manual && profile.ipv4) {
			const address = profile.ipv4[key];
			return address === undefined ? '' : formatIPv4(address);
		}
		return this.apctl.getAddressInfo(addressField, id) ?? '';
	}

	@nativeFunction(0x434D4B3A, 150)
	@U32 sceUtilityGetNetParam(@I32 id: number, @I32 param: NetParam, @PTR output: Stream | null) {
		return this.withNetProfile(id, profileId => this.readNetParam(profileId, param, output));
	}

	private readNetParam(id: number, param: NetParam, output: Stream | null) {
		const profile = this.netProfile(id);
		if (!profile) return SceKernelErrors.ERROR_NETPARAM_BAD_NETCONF;
		const proxyCredential = netParamProxyCredentials[param], authCredential = netParamAuthCredentials[param];
		if (proxyCredential || authCredential) {
			const bytes = authCredential ? profile.authentication?.[authCredential]?.subarray(0, wlanAuthCredentialSize[authCredential] - 1) :
				profile.proxyCredentials?.[proxyCredential!]?.subarray(0, wlanProxyCredentialSize - 1);
			if (!output || output.available <= (bytes?.length ?? 0)) return SceKernelErrors.ERROR_INVALID_POINTER;
			if (bytes) output.writeBytes(bytes);
			output.writeUInt8(0);
			return 0;
		}
		const addressField = netParamAddressFields[param];
		const length = addressField === undefined ? netParamStringLengths[param] : apctlAddressLength;
		if (length !== undefined) {
			if (!output || output.available < length) return SceKernelErrors.ERROR_INVALID_POINTER;
			const field = new Uint8Array(length);
			const text = addressField !== undefined ? this.netParamAddress(profile, id, param, addressField) :
				param === NetParam.Name ? profile.name : param === NetParam.Ssid ? profile.ssid : profile.proxy?.hostname ?? '';
			new TextEncoder().encodeInto(text, field.subarray(0, param === NetParam.Ssid ? length : length - 1));
			output.writeBytes(field);
			return 0;
		}
		const value = param === NetParam.UseProxy ? Number(profile.proxy?.enabled ?? false) :
			param === NetParam.ProxyPort ? profile.proxy?.port ?? 0 : this.netParamValue(profile, param);
		if (value === undefined) return SceKernelErrors.ERROR_NETPARAM_BAD_PARAM;
		if (!output || output.available < 4) return SceKernelErrors.ERROR_INVALID_POINTER;
		output.writeInt32(value);
		return 0;
	}

	@nativeFunction(0x4FED24D8, 150)
	@U32 sceUtilityGetNetParamLatestID(@PTR output: Stream | null) {
		if (!output || output.available < 4) return SceKernelErrors.ERROR_INVALID_POINTER;
		return this.registry.withPersistedRegistry(() => {
			output.writeInt32(this.registry.getNetworkLatestId());
			return 0;
		});
	}

	setNetParamLatestID(id: number) {
		if (id < 1 || id > 24) return SceKernelErrors.ERROR_NETPARAM_BAD_CONFIG_ID;
		return this.registry.setNetworkLatestId(id);
	}

	@nativeFunction(0xC629AF26, 150)
	@U32 sceUtilityLoadAvModule(@U32 id: number, @THREAD thread: Thread) {
		if (id > 7) return SceKernelErrors.ERROR_AV_MODULE_BAD_ID;
		return this.delayUtilityCall(thread, 25000, this.loadModule(PspModule.PSP_MODULE_AV_AVCODEC + id, 'av'));
	}

	@nativeFunction(0xF7D8D092, 150)
	@U32 sceUtilityUnloadAvModule(@U32 id: number, @THREAD thread: Thread) {
		if (id > 7) return SceKernelErrors.ERROR_AV_MODULE_BAD_ID;
		return this.delayUtilityCall(thread, 800, this.unloadModule(PspModule.PSP_MODULE_AV_AVCODEC + id, 'av'));
	}
}

const appletModulePaths = new Map([
	['htmlviewer_ui', 'flash0:/vsh/module/htmlviewer_ui.prx'],
	['hvauth_r', 'flash0:/vsh/module/hvauth_r.prx'],
	['hvauth_t', 'flash0:/vsh/module/hvauth_t.prx'],
	['netfront', 'flash0:/vsh/module/netfront.prx'],
	['mgvideo', 'flash0:/kd/mgvideo.prx'],
	['mm_flash', 'flash0:/vsh/module/mm_flash.prx'],
	['libslim', 'flash0:/vsh/module/libslim.prx'],
	['libwww', 'flash0:/vsh/module/libwww.prx'],
	['libfont_hv', 'flash0:/vsh/module/libfont_hv.prx'],
]);

export class sceUtility_private {
	constructor(private readonly context: EmulatorContext) { }

	private get loader() {
		return this.context.moduleManager.getByName('ModuleMgrForUser').getInstance(ModuleMgrForUser)!;
	}

	@nativeFunction(0x00948E27, 200)
	@nativeFunction(0x6324267B, 350)
	@nativeFunction(0xE3A07780, 370)
	@nativeFunction(0xB1614D56, 380)
	@nativeFunction(0x77838187, 395)
	@nativeFunction(0xAED4DD54, 420)
	@nativeFunction(0xEF6B75B3, 500)
	@nativeFunction(0x8DAA397B, 570)
	@nativeFunction(0x08AC201E, 600)
	@nativeFunction(0xE7C368AC, 630)
	@nativeFunction(0x048BFC46, 660)
	@I32 sceUtilityAppletLoadModule(@STRING name: string | null, @U32 _flags: number, @U32 options: number, @THREAD thread: Thread) {
		const path = name === null ? undefined : appletModulePaths.get(name);
		if (path === undefined) return -1;
		return this.loader.loadModule(path, options, thread, thread.isKernelMode);
	}

	@nativeFunction(0x4ACD6532, 200)
	@nativeFunction(0xF7B30D67, 350)
	@nativeFunction(0x4559DE9A, 370)
	@nativeFunction(0x77A96919, 380)
	@nativeFunction(0xFA8F6D15, 395)
	@nativeFunction(0xD4B6B680, 420)
	@nativeFunction(0x8E7B9318, 500)
	@nativeFunction(0x1099350D, 570)
	@nativeFunction(0xA4018A2A, 600)
	@nativeFunction(0x70BBDB98, 630)
	@nativeFunction(0x78A2FE0C, 660)
	@I32 sceUtilityAppletUnloadModule(@I32 id: number, @THREAD thread: Thread) {
		return this.loader.sceKernelUnloadModule(id, thread);
	}
}

export class sceUtility_netparam_internal {
	constructor(private context: EmulatorContext) {}

	private get utility() { return this.context.moduleManager.getByName('sceUtility').getInstance(sceUtility)!; }

	private updateSavedProfile(edit: WlanProfileEdit) {
		const {config, wlanProfileStore} = this.context;
		return wlanProfileStore ? wlanProfileStore.update(edit) : applyWlanProfileEdit(config, edit(config.wlanProfiles ?? {}));
	}

	@nativeFunction(0x3FD8CCFB, 150)
	@nativeFunction(0x67C2105B, 150)
	@U32 sceUtilityGetNetParamInt(@I32 id: number, @I32 param: NetParam, @PTR output: Stream | null) {
		return this.utility.sceUtilityGetNetParam(id, param, output);
	}

	@nativeFunction(0x8E8E3AA3, 150)
	@nativeFunction(0x6D77B975, 150)
	@U32 sceUtilitySetNetParamLatestID(@I32 id: number) {
		return this.utility.setNetParamLatestID(id);
	}

	@nativeFunction(0x072DEBF2, 150)
	@nativeFunction(0x636A8F8F, 350)
	@nativeFunction(0xD9AF57C6, 370)
	@nativeFunction(0x2ED98100, 380)
	@nativeFunction(0xC43B42B7, 395)
	@nativeFunction(0x43C63E06, 420)
	@nativeFunction(0xF547B8FC, 500)
	@nativeFunction(0xB3919B30, 570)
	@nativeFunction(0x90B83B5C, 600)
	@nativeFunction(0x294F324E, 630)
	@nativeFunction(0x6B1BC62C, 660)
	@U32 sceUtilityCreateNetParam(@I32 id: number) {
		if (id < 0 || id > 24) return SceKernelErrors.ERROR_NETPARAM_BAD_CONFIG_ID;
		if (id === 0) {
			const config = this.context.config;
			return config.wlanProfile(0) === undefined
				? applyWlanProfileEdit(config, {id, profile: {name: '', ssid: ''}}) : SceKernelErrors.ERROR_NETPARAM_BAD_NETCONF;
		}
		return this.updateSavedProfile(profiles => profiles[id] === undefined
			? {id, profile: {name: '', ssid: ''}, clearDraft: true} : SceKernelErrors.ERROR_NETPARAM_BAD_NETCONF);
	}

	@nativeFunction(0x9CE50172, 150)
	@nativeFunction(0x854ACDD6, 350)
	@nativeFunction(0x1E3D87A0, 370)
	@nativeFunction(0xFD421B8D, 380)
	@nativeFunction(0x157244CD, 395)
	@nativeFunction(0xCAE957D8, 420)
	@nativeFunction(0x0BA36F3F, 500)
	@nativeFunction(0x30C52604, 570)
	@nativeFunction(0xE2AA9609, 600)
	@nativeFunction(0x069F9E82, 630)
	@nativeFunction(0x61D0686E, 660)
	@U32 sceUtilityDeleteNetParam(@I32 id: number) {
		if (id < 0 || id > 24) return SceKernelErrors.ERROR_NETPARAM_BAD_CONFIG_ID;
		if (id === 0) {
			const config = this.context.config;
			return config.wlanProfile(0) === undefined
				? SceKernelErrors.ERROR_NETPARAM_BAD_NETCONF : applyWlanProfileEdit(config, {id, profile: null});
		}
		return this.updateSavedProfile(profiles => profiles[id] === undefined
			? SceKernelErrors.ERROR_NETPARAM_BAD_NETCONF : {id, profile: null});
	}

	@nativeFunction(0xFB0C4840, 150)
	@nativeFunction(0xD6F3CC68, 350)
	@nativeFunction(0x6DCBD306, 370)
	@nativeFunction(0x9CB24205, 380)
	@nativeFunction(0x82B169DC, 395)
	@nativeFunction(0xAA238BA4, 420)
	@nativeFunction(0xBEE92A0A, 500)
	@nativeFunction(0xB792E3C9, 570)
	@nativeFunction(0xE9A91104, 600)
	@nativeFunction(0x710C338C, 630)
	@nativeFunction(0x4CB183A4, 660)
	@U32 sceUtilityCopyNetParam(@I32 source: number, @I32 target: number) {
		if (source < 0 || source > 24 || target < 0 || target > 24) return SceKernelErrors.ERROR_NETPARAM_BAD_CONFIG_ID;
		const config = this.context.config;
		const draft = source === 0 ? config.wlanProfile(0) : undefined;
		const copy: WlanProfileEdit = profiles => {
			const profile = source === 0 ? draft : config.wlanProfile(source, profiles);
			return profile ? {id: target, profile: copyWlanProfile(profile)} :
				SceKernelErrors.ERROR_NETPARAM_BAD_NETCONF;
		};
		if (target === 0) return this.context.withWlanProfiles(() => applyWlanProfileEdit(config, copy(config.wlanProfiles ?? {})));
		return this.updateSavedProfile(copy);
	}

	@nativeFunction(0xFC4516F3, 150)
	@nativeFunction(0x3073F954, 350)
	@nativeFunction(0x1E580C3C, 370)
	@nativeFunction(0xA809D346, 380)
	@nativeFunction(0x05E1354C, 395)
	@nativeFunction(0xF4A52BA9, 420)
	@nativeFunction(0x4CBB0CA0, 500)
	@nativeFunction(0x1DBDE32A, 570)
	@nativeFunction(0xE042EE9D, 600)
	@nativeFunction(0xD2A93580, 630)
	@nativeFunction(0x5D63AA06, 660)
	@U32 sceUtilitySetNetParam(@I32 param: NetParam, @PTR input: Stream | null) {
		if (!input) return SceKernelErrors.ERROR_INVALID_POINTER;
		const config = this.context.config;
		const profile = config.wlanProfile(0) ?? {name: '', ssid: ''};
		const authOption = netParamAuthOptions[param];
		if (authOption) {
			if (input.available < 4) return SceKernelErrors.ERROR_INVALID_POINTER;
			const value = input.readUInt32();
			if (value > wlanAuthOptionMax[authOption]) return SceKernelErrors.ERROR_NETPARAM_BAD_PARAM;
			config.wlanProfiles[0] = {...profile, authentication: {...profile.authentication, [authOption]: value}};
			return 0;
		}
		const proxyCredential = netParamProxyCredentials[param], authCredential = netParamAuthCredentials[param];
		if (proxyCredential || authCredential) {
			if (!input.available) return SceKernelErrors.ERROR_INVALID_POINTER;
			const capacity = authCredential ? wlanAuthCredentialSize[authCredential] : wlanProxyCredentialSize;
			const bytes = input.readBytes(Math.min(capacity, input.available));
			const end = bytes.indexOf(0);
			if (end < 0) return SceKernelErrors.ERROR_NETPARAM_BAD_PARAM;
			const value = bytes.slice(0, end);
			config.wlanProfiles[0] = authCredential ? {...profile, authentication: {...profile.authentication, [authCredential]: value}} :
				{...profile, proxyCredentials: {...profile.proxyCredentials, [proxyCredential!]: value}};
			return 0;
		}
		const key = netParamIpv4Fields[param];
		if (param === NetParam.StaticIp) return this.setIpv4(profile, input, 'manual');
		if (param === NetParam.ManualDns) return this.setIpv4(profile, input, 'manualDns');
		if (key) return this.setIpv4(profile, input, key);
		if (param === NetParam.StartBrowser) {
			if (input.available < 4) return SceKernelErrors.ERROR_INVALID_POINTER;
			const value = input.readUInt32();
			if (value > 1) return SceKernelErrors.ERROR_NETPARAM_BAD_PARAM;
			config.wlanProfiles[0] = {...profile, startBrowser: value === 1};
			return 0;
		}
		if (param === NetParam.WifiConfig) {
			if (input.available < 4) return SceKernelErrors.ERROR_INVALID_POINTER;
			const value = input.readUInt32();
			if (value > 3) return SceKernelErrors.ERROR_NETPARAM_BAD_PARAM;
			config.wlanProfiles[0] = {...profile, wifiConfig: value};
			return 0;
		}
		const length = netParamStringLengths[param];
		const proxy = {...(profile.proxy ?? {enabled: false, hostname: '', port: 0})};
		if (length !== undefined) {
			const bytes = input.readBytes(Math.min(length, input.available));
			const terminator = bytes.indexOf(0);
			if (terminator < 0 && (param !== NetParam.Ssid || bytes.length < length)) return SceKernelErrors.ERROR_NETPARAM_BAD_PARAM;
			const text = new TextDecoder().decode(terminator < 0 ? bytes : bytes.subarray(0, terminator));
			if (param === NetParam.ProxyServer) {
				const hostname = text ? normalizeProxyHostname(text) : '';
				if (hostname === undefined || hostname.length >= length) return SceKernelErrors.ERROR_NETPARAM_BAD_PARAM;
				proxy.hostname = hostname;
			} else {
				config.wlanProfiles[0] = {...profile, [param === NetParam.Name ? 'name' : 'ssid']: text};
				return 0;
			}
		} else {
			if (param !== NetParam.UseProxy && param !== NetParam.ProxyPort) return SceKernelErrors.ERROR_NETPARAM_BAD_PARAM;
			if (input.available < 4) return SceKernelErrors.ERROR_INVALID_POINTER;
			const value = input.readUInt32();
			if (param === NetParam.UseProxy) {
				if (value > 1) return SceKernelErrors.ERROR_NETPARAM_BAD_PARAM;
				proxy.enabled = value !== 0;
			} else {
				if (value > 0xffff) return SceKernelErrors.ERROR_NETPARAM_BAD_PARAM;
				proxy.port = value;
			}
		}
		config.wlanProfiles[0] = {...profile, proxy};
		return 0;
	}

	private setIpv4(profile: WlanProfile, input: Stream, key: keyof WlanIpv4Settings) {
		const ipv4 = {...(profile.ipv4 ?? {manual: false})};
		if (key === 'manual' || key === 'manualDns') {
			if (input.available < 4) return SceKernelErrors.ERROR_INVALID_POINTER;
			const mode = input.readUInt32();
			if (mode > 1) return SceKernelErrors.ERROR_NETPARAM_BAD_PARAM;
			ipv4[key] = mode === 1;
		} else {
			const data = input.readBytes(Math.min(apctlAddressLength, input.available));
			const terminator = data.indexOf(0);
			if (terminator === -1) return SceKernelErrors.ERROR_NETPARAM_BAD_PARAM;
			const text = new TextDecoder().decode(data.subarray(0, terminator));
			const guestAddress = parseIPv4(text, true);
			if (guestAddress === undefined) return SceKernelErrors.ERROR_NETPARAM_BAD_PARAM;
			const address = Stream.fromSize(4).writeUInt32(guestAddress).sliceWithLength(0, 4).readUInt32BE();
			if (formatIPv4(address) !== text) return SceKernelErrors.ERROR_NETPARAM_BAD_PARAM;
			ipv4[key] = address;
		}
		this.context.config.wlanProfiles[0] = {...profile, ipv4};
		return 0;
	}
}

export const enum NetParam {
	Name = 0,
	Ssid = 1,
	Security = 2,
	WepKey = 3,
	StaticIp = 4,
	Ip = 5,
	Netmask = 6,
	Gateway = 7,
	ManualDns = 8,
	PrimaryDns = 9,
	SecondaryDns = 10,
	ProxyUser = 11,
	ProxyPass = 12,
	UseProxy = 13,
	ProxyServer = 14,
	ProxyPort = 15,
	Version = 16,
	EapType = 18,
	EapUsername = 19,
	EapPassword = 20,
	WpaKeyType = 21,
	WpaKey = 22,
	StartBrowser = 23,
	WifiConfig = 24,
}

const netParamAuthOptions: Partial<Record<NetParam, WlanAuthOption>> = {
	[NetParam.Security]: 'security',
	[NetParam.EapType]: 'eapType',
	[NetParam.WpaKeyType]: 'wpaKeyType',
};

const netParamAuthCredentials: Partial<Record<NetParam, WlanAuthCredential>> = {
	[NetParam.WepKey]: 'wepKey',
	[NetParam.EapUsername]: 'eapUsername',
	[NetParam.EapPassword]: 'eapPassword',
	[NetParam.WpaKey]: 'wpaKey',
};

const netParamProxyCredentials: Partial<Record<NetParam, 'username' | 'password'>> = {
	[NetParam.ProxyUser]: 'username',
	[NetParam.ProxyPass]: 'password',
};

const netParamAddressFields: Partial<Record<NetParam, ApctlAddressField>> = {
	[NetParam.Ip]: ApctlAddressField.Ip,
	[NetParam.Netmask]: ApctlAddressField.Netmask,
	[NetParam.Gateway]: ApctlAddressField.Gateway,
	[NetParam.PrimaryDns]: ApctlAddressField.PrimaryDns,
	[NetParam.SecondaryDns]: ApctlAddressField.SecondaryDns,
};

type WlanIpv4Field = Exclude<keyof WlanIpv4Settings, 'manual' | 'manualDns'>;
const netParamIpv4Fields: Partial<Record<NetParam, WlanIpv4Field>> = {
	[NetParam.Ip]: 'ip',
	[NetParam.Netmask]: 'mask',
	[NetParam.Gateway]: 'gateway',
	[NetParam.PrimaryDns]: 'primaryDns',
	[NetParam.SecondaryDns]: 'secondaryDns',
};

const netParamStringLengths: Partial<Record<NetParam, number>> = {
	[NetParam.Name]: 64,
	[NetParam.Ssid]: 32,
	[NetParam.ProxyServer]: 128,
};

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
	SCREENSHOT_READY = 5,
}

enum DialogType { Savedata, Message, Osk, GameInstall, Netconf, Screenshot, NpSignin, InstalledTitle, GameSharing, Psn, StoreCheckout }

interface GameSharingDialog {
    pointer: Stream;
    name: string;
    path?: string;
    address: number;
    size: number;
    upload?: GameSharingUpload;
    program?: Uint8Array<ArrayBuffer>;
    recipients: 1 | 4;
    status: DialogStepEnum;
    transition: number;
    cancelButton: PspCtrlButtons;
    previousButtons: PspCtrlButtons;
}

interface GameSharingUpload {
    entry: number;
    argument: number;
    pending?: Thread;
    written: number;
    buffer?: Uint8Array<ArrayBuffer>;
}

interface GameSharingUploadCall {
    utility: sceUtility;
    dialog: GameSharingDialog;
    thread: Thread;
    upload: GameSharingUpload;
    output: number;
}

interface InstalledTitleDialog {
    pointer: Stream;
    status: DialogStepEnum;
    transition: number;
}

const screenshotParameterSizes = [0x1b4, 0x3a0, 0x3a4];
const enum ScreenshotStartMode { Prompt = 0, Automatic = 1, PromptList = 2, List = 3, ContinuousFinish = 4, ContinuousAuto = 5 }
const enum ScreenshotSeriesMode { Start = 100, Finish = 101, Capture = 102 }

function screenshotStartupMode(startupType: number) {
    // PPSSPP observed raw value 100 for continuous capture in Dream Club Portable.
    return startupType === ScreenshotSeriesMode.Start ? ScreenshotStartMode.ContinuousAuto : startupType & 7;
}

interface HtmlViewerDialog {
    pointer: Stream;
    workspace: MemoryPartition;
    language: PspLanguages;
    url?: string;
    status: DialogStepEnum;
    transition: number;
    previousButtons: PspCtrlButtons;
}

const enum NpSigninOutcome { Canceled = 2, Failed = 3 }

interface NpSigninDialog {
    pointer: Stream;
    status: DialogStepEnum;
    transition: number;
    cancelButton: PspCtrlButtons;
    previousButtons: PspCtrlButtons;
    outcome?: NpSigninOutcome;
}

interface OnlineDialog {
    pointer: Stream;
    status: DialogStepEnum;
    transition: number;
}

interface ScreenshotDialog {
    pointer: Stream;
    continuous: boolean;
    prompt?: boolean;
    list?: boolean;
    status: DialogStepEnum;
    transition: number;
    seriesResult?: number;
}

enum NetconfAction { ConnectAccessPoint, ShowAccessPointStatus, ConnectAdhoc, ConnectLastAccessPoint, CreateAdhoc, JoinAdhoc }

interface NetconfDialog {
    pointer: Stream;
    group: string;
    action: NetconfAction;
    status: DialogStepEnum;
    transition: number;
    expires: number;
    started?: boolean;
    profile?: number;
}

enum OskResult { Unchanged, Cancelled, Changed }

interface OskDialog {
    pointer: Stream;
    base: PspUtilityDialogCommon;
    data: Stream;
    fields: OskField[];
    index: number;
    status: DialogStepEnum;
}

class OskField extends Struct {
    @StructInt32 mode = 0;
    @StructInt32 attributes = 0;
    @StructInt32 language = 0;
    @StructInt32 hide = 0;
    @StructUInt32 type = 0;
    @StructInt32 lines = 0;
    @StructInt32 reserved = 0;
    @StructUInt32 description = 0;
    @StructUInt32 initial = 0;
    @StructUInt32 capacity = 0;
    @StructUInt32 output = 0;
    @StructInt32 result = 0;
    @StructUInt32 limit = 0;
}

interface SavedataDialog {
    params: SceUtilitySavedataParam;
    pointer: Stream;
    status: DialogStepEnum;
    updating: boolean;
    pickerResult?: number;
}

interface MessageDialog {
    params: PspUtilityMsgDialogParams;
    pointer: Stream;
    result: number;
    status: DialogStepEnum;
    updates: number;
    aborted: boolean;
    button?: MessageButton;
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

const usbDriverModules = [
	{id: PspModule.PSP_MODULE_USB_PSPCM, legacyId: 1, names: ['USBPSPCommunicationDriver']},
	{id: PspModule.PSP_MODULE_USB_MIC, legacyId: 3, names: ['USBMicDriver']},
	{id: PspModule.PSP_MODULE_USB_CAM, legacyId: 4, names: ['USBCamDriver', 'USBCamMicDriver']},
	{id: PspModule.PSP_MODULE_USB_GPS, legacyId: 5, names: ['USBGps_Driver']},
];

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
	Error = 0,
	Text = 1,
}

const enum MessageOption {
	TextSound = 0x1,
	NoSound = 0x2,
	YesNo = 0x10,
	Ok = 0x20,
	NoCancel = 0x80,
	DefaultNo = 0x100,
	V2TextSupported = TextSound | YesNo | DefaultNo,
	V3Supported = V2TextSupported | NoSound | Ok | NoCancel,
}

const enum MessageButton { None, Yes, No, Back }

class PspUtilityDialogCommon extends Struct {
	@StructInt32 size = 0; // 0000 - Size of the structure
	@StructInt32 language = PspLanguages.SPANISH; // 0004 - Language
	@StructInt32 buttonSwap = ButtonPreference.JAP; // 0008 - 0 confirms with circle, 1 with cross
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
	ListAllDelete = 7, // PSP_UTILITY_SAVEDATA_LISTALLDELETE = 7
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
    Name = 0, FirstList = 1, LastList = 2, Latest = 3, Oldest = 4,
    FirstData = 5, LastData = 6, FirstEmpty = 7, LastEmpty = 8,
}

class PspUtilitySavedataFileData extends Struct {
	@StructInt32 bufferPointer = 0; // 0000 -
    @StructInt32 bufferSize = 0; // 0004 -
    @StructInt32 size = 0; // 0008 - why are there two sizes?
    @StructInt32 unknown = 0; // 000C -
}

// The PSP passes fixed byte arrays. Keep them opaque until a reader needs
// display text. A Sizes request doesn't even consume the description.
function savedataText(length: number) {
    return StructMember({
        length,
        read(stream: Stream) {
            const bytes = stream.readBytes(length);
            const zero = bytes.indexOf(0);
            return bytes.slice(0, zero < 0 ? length : zero + 1);
        },
        write(stream: Stream, value: Uint8Array) {
            const bytes = stream.readBytes(length);
            bytes.fill(0);
            bytes.set(value.subarray(0, length));
        },
    });
}

class PspUtilitySavedataSFOParam extends Struct {
    @savedataText(0x80) title = new Uint8Array(1);
    @savedataText(0x80) savedataTitle = new Uint8Array(1);
    @savedataText(0x400) detail = new Uint8Array(1);
	@StructUInt8 parentalLevel = 0; // 0500 -
	@StructStructArray(UInt8, 3) unknown = [0, 0, 0]; // 0501 -
}

class SceUtilitySavedataParam extends Struct {
	@StructMember(PspUtilityDialogCommon.struct) base = new PspUtilityDialogCommon(); // 0000 - PspUtilityDialogCommon
	@StructInt32 mode = <PspUtilitySavedataMode>0; // 0030 -
	@StructInt32 bind = 0; // 0034 -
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
	@StructUInt32 focus = PspUtilitySavedataFocus.Name; // 05C8 -Initial focus for lists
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

class SavedataIdListEntry extends Struct {
    @StructUInt32 mode = 0x11ff;
    @StructMember(ScePspDateTime.struct) timeCreation = new ScePspDateTime();
    @StructMember(ScePspDateTime.struct) timeLastAccess = new ScePspDateTime();
    @StructMember(ScePspDateTime.struct) timeLastModification = new ScePspDateTime();
    @StructStructStringz(20) name = '';
}

class SavedataFileListEntry extends Struct {
    @StructUInt32 mode = 0x21ff;
    @StructUInt32 attributes = 0;
    @StructInt64 size = 0;
    @StructMember(ScePspDateTime.struct) timeCreation = new ScePspDateTime();
    @StructMember(ScePspDateTime.struct) timeLastAccess = new ScePspDateTime();
    @StructMember(ScePspDateTime.struct) timeLastModification = new ScePspDateTime();
    @StructStructStringz(16) name = '';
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
	@StructInt32 result = 0
	@StructInt32 mode = PspUtilityMsgDialogMode.Error
	@StructInt32 errorValue: number = 0 // uint
	@StructStructUtf8Stringz(512) message: string = '' // byte[512]
	@StructInt32 options = 0
	@StructInt32 buttonPressed = 0
}

registerStateTypes('hle.utility', {
    PspUtilityDialogCommon, PspUtilitySavedataFileData, PspUtilitySavedataSFOParam, SceUtilitySavedataParam, PspUtilityMsgDialogParams, OskField,
});
