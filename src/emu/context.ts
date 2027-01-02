import {DisplayFrameBuffer, IPspDisplay} from "../core/display";
import {Config} from "../hle/config";
import {IPspController} from "../core/controller";
import {Battery} from "../core/battery";
import {PspRtc} from "../core/rtc";
import {PspAudio} from "../core/audio";
import {Memory} from "../core/memory";
import type {MediaEngine} from "../core/media_engine";
import {InterruptManager} from "../core/interrupt";
import {PromiseFast, Signal1} from "../global/utils";
import {PspGpu} from "../core/gpu/gpu_core";
import {NetManager} from "../hle/manager/net";
import {MemoryManager} from "../hle/manager/memory";
import {ThreadManager} from "../hle/manager/thread";
import {CallbackManager} from "../hle/manager/callback";
import {ModuleManager} from "../hle/manager/module";
import {KernelObjects} from "../hle/manager/kernelobjects";
import {FileManager} from "../hle/manager/file";
import {Interop} from "../hle/manager/interop";
import type {sceJpeg} from "../hle/module/sceJpeg";
import type {sceUsb, sceUsbCam} from "../hle/module/sceUsbCam";
import type {CameraPort} from "../core/camera";
import type {MicrophonePort} from "../core/microphone";
import type {GpsPort} from "../core/gps";
import type {InfraredTransmission} from "../core/infrared";
import type {sceUsbGps} from "../hle/module/sceUsbGps";
import type {sceAudiocodec} from "../hle/module/sceAudiocodec";
import type {sceAac} from "../hle/module/sceAac";
import type {sceAtrac3plus} from "../hle/module/sceAtrac3plus";
import type {sceNetAdhocctl} from "../hle/module/sceNetAdhocctl";
import type {sceHttp} from "../hle/module/sceHttp";
import type {MediaAvcContext} from "../hle/module/sceVideocodec";
import {PspLanguages} from "../hle/structs";
import type {MyStorage} from "../hle/vfs/indexeddb";
import type {WlanProfileStore} from "../hle/manager/wlan_profile_store";

export interface ISymbol {
	address: number;
	size: number;
	name: string;
}

export interface ISymbolLookup {
	getSymbolAt(address: number): ISymbol | null;
}

export interface SavedataPreview {
    empty?: boolean;
    name: string;
    title: string;
    saveTitle: string;
    detail: string;
    modified: number;
    size: number;
    broken: boolean;
    icon?: Uint8Array;
}

export interface SavedataPicker {
    saving?: boolean;
    phase: 'list' | 'loaded' | 'saved' | 'failed';
    entries: SavedataPreview[];
    selected: number;
    dateFormat: Config['dateFormat'];
    use12HourClock: boolean;
    screenshotPreviews?: MessagePort;
}

export interface ScreenshotPreviewResponse {
    index: number;
    bytes?: ArrayBuffer;
}

export interface SystemMessageOptions {
    language?: PspLanguages;
    yesNo?: boolean;
    defaultNo?: boolean;
    canCancel?: boolean;
    cancelOnly?: boolean;
    swapButtons?: boolean;
    input?: {value: string, maxLength: number, type: number, password: boolean};
    savedata?: SavedataPicker;
    overwriteSavedata?: boolean;
    browser?: {url?: string};
    selectableText?: boolean;
    progress?: MessagePort;
    signal?: AbortSignal;
}

export interface SystemProgressRow {
    label: string;
    percent: number;
}

export type SystemMessageResult = boolean | string | null | undefined;

export interface HeadphoneRemoteInput {
    keys: number;
    wakeup: boolean;
}

const headphoneRemoteKeyMask = 0xbd;

export interface PspGameParameters {
    product: string;
    parental: number;
    savedataId: string;
    appVersion: string;
    bootable: number;
    opnssmpVersion: number;
    firmwareVersion: string;
}

export type GeInterface = Pick<PspGpu, 'setCallback' | 'unsetCallback' | 'listEnqueue' | 'dequeueList' |
    'saveContext' | 'restoreContext' | 'state' | 'getStack' | 'updateStallAddr' | 'updateCurrentStallAddr' |
    'isHostOnlySync' | 'continueList' | 'breakLists'> &
    {
        drawSync(mode: Parameters<PspGpu['drawSync']>[0], canYield?: boolean): ReturnType<PspGpu['drawSync']>;
        finishRenderTargetWrites(immediate?: DisplayFrameBuffer): boolean;
        listSync(...args: [...Parameters<PspGpu['listSync']>, canYield?: boolean]): ReturnType<PspGpu['listSync']> | PromiseFast<number>;
        whenHostWaitNeedsGuest?(waiting: PromiseFast<number>): PromiseFast<void> | undefined;
        waitForIdleDraw?(wake: () => void): boolean;
        waitForSnapshotSync?(): Promise<void> | undefined;
    };

export class EmulatorContext {
    private static readonly remoteGe = new WeakMap<EmulatorContext, GeInterface>();
    private static readonly registryDatabases = new WeakMap<EmulatorContext, () => Promise<MyStorage>>();
    private static readonly httpCookieDatabases = new WeakMap<EmulatorContext, () => Promise<MyStorage>>();
    private static readonly wlanProfileStores = new WeakMap<EmulatorContext, WlanProfileStore>();
    private static readonly infraredOutputs = new WeakMap<EmulatorContext, Signal1<InfraredTransmission>>();
    private static readonly powerDevices = new WeakMap<EmulatorContext, {
        suspend: (armAlarm: boolean) => boolean; resume: () => number; standby: () => boolean;
    }>();
    // Dismissed diagnostics belong to the current launch and stay outside save states.
    private static readonly reportedUnlinkedImports = new WeakMap<EmulatorContext, Set<string>>();

    get onInfraredTransmission() { return EmulatorContext.infraredOutputs.get(this)!; }

    inheritUnlinkedImportReports(previous: EmulatorContext) {
        const reported = EmulatorContext.reportedUnlinkedImports.get(previous);
        if (reported) EmulatorContext.reportedUnlinkedImports.set(this, reported);
    }

    reportUnlinkedImport(name: string) {
        if (!this.showSystemMessage) return;
        const reports = EmulatorContext.reportedUnlinkedImports;
        let reported = reports.get(this);
        if (!reported) reports.set(this, reported = new Set());
        if (reported.has(name)) return;
        reported.add(name);
        const title = this.config.language === PspLanguages.SPANISH ? 'Función de PSP sin implementar' : 'Unimplemented PSP function';
        const message = [title, ...name.split(':')].join('\n');
        try {
            void Promise.resolve(this.showSystemMessage(message)).catch(error => console.warn(message, error));
        } catch (error) {
            console.warn(message, error);
        }
    }

    get ge(): GeInterface { return EmulatorContext.remoteGe.get(this) ?? this.gpu; }
    setGeBackend(ge?: GeInterface) {
        if (ge) EmulatorContext.remoteGe.set(this, ge);
        else EmulatorContext.remoteGe.delete(this);
    }

    get registryStorage() { return EmulatorContext.registryDatabases.get(this)?.(); }
    setRegistryStorage(open: () => Promise<MyStorage>) { EmulatorContext.registryDatabases.set(this, open); }

    get httpCookieStorage() { return EmulatorContext.httpCookieDatabases.get(this)?.(); }
    setHttpCookieStorage(open: () => Promise<MyStorage>) { EmulatorContext.httpCookieDatabases.set(this, open); }

    get wlanProfileStore() { return EmulatorContext.wlanProfileStores.get(this); }
    setWlanProfileStore(store: WlanProfileStore) { EmulatorContext.wlanProfileStores.set(this, store); }

    withWlanProfiles<T>(action: () => T) {
        const loading = this.wlanProfileStore?.load();
        return loading ? loading.then(action) : action();
    }

    get powerDevice() { return EmulatorContext.powerDevices.get(this); }
    setPowerDevice(suspend: (armAlarm: boolean) => boolean, resume: () => number, standby: () => boolean) {
        EmulatorContext.powerDevices.set(this, {suspend, resume, standby});
    }

    readonly kernelObjects = new KernelObjects();
    readonly avcContexts = new Map<number, MediaAvcContext>();
    // @ts-ignore
    display: IPspDisplay;
    // @ts-ignore
    config: Config;
    // @ts-ignore
    controller: IPspController;
    // @ts-ignore
    rtc: PspRtc;
    // @ts-ignore
    gpu: PspGpu;
    // @ts-ignore
    netManager: NetManager;
    // @ts-ignore
    memoryManager: MemoryManager;
    // @ts-ignore
    threadManager: ThreadManager;
    // @ts-ignore
    callbackManager: CallbackManager;
    // @ts-ignore
    moduleManager: ModuleManager;
    // @ts-ignore
    audio: PspAudio;
    // @ts-ignore
    memory: Memory;
    mediaEngine!: MediaEngine;
    // @ts-ignore
    fileManager: FileManager;
    // @ts-ignore
    interruptManager: InterruptManager;
    // @ts-ignore
    symbolLookup: ISymbolLookup;
    // @ts-ignore
    interop: Interop;
    // @ts-ignore
    battery: Battery;
	onStdout = new Signal1<string>();
	onStderr = new Signal1<string>();

	container: any = {};
	gameTitle = 'unknown';
	gameId = 'unknown';
    executablePath?: string;
    gameParameters?: PspGameParameters;
    compiledSdkVersion = 0;
    compilerVersion = 0;
    // Virtual development-kit switches and LEDs exposed through UtilsForUser.
    debugSwitches = 0;
    debugLeds = 0;
    // Bits 0, 1, and 2 report the Memory Stick, WLAN, and power indicators.
    ledState = 4;
    jpeg?: sceJpeg;
    camera?: CameraPort;
    microphone?: MicrophonePort;
    gps?: GpsPort;
    usbHostConnection = {connected: false, powered: false};
    headphoneConnected = false;
    headphoneRemote?: HeadphoneRemoteInput;
    headphoneRemotePowerControl = 0;
    private headphoneRemoteLatch?: {make: number; break: number; press: number; release: number};
    powerSwitchPressed = false;
    umdMedia?: {inserted: boolean};
    usb?: sceUsb;
    usbCam?: sceUsbCam;
    usbGps?: sceUsbGps;
    audiocodec?: sceAudiocodec;
    aac?: sceAac;
    atrac?: sceAtrac3plus;
    adhocControl?: sceNetAdhocctl;
    http?: sceHttp;
    loadExecApiType?: number;
    loadExec?: (path: string, args: Uint8Array | undefined, apiType?: number) => Promise<number>;
    loadExecInstalledTitle?: (path: string) => Promise<number>;
    loadExecBuffer?: (data: ArrayBuffer, args: Uint8Array, apiType?: number) => Promise<number>;
    showSystemMessage?: (message: string, options?: SystemMessageOptions) => SystemMessageResult | Promise<SystemMessageResult>;

    constructor(infraredOutput = new Signal1<InfraredTransmission>()) {
        EmulatorContext.infraredOutputs.set(this, infraredOutput);
    }

    get headphoneRemoteKeys() {
        return this.headphoneRemotePowerControl ? (this.headphoneRemote?.keys ?? 0) & headphoneRemoteKeyMask : 0;
    }

    setHeadphoneRemoteInput(input: HeadphoneRemoteInput | undefined) {
        const previous = this.headphoneRemoteKeys;
        this.headphoneRemote = input && {...input};
        this.latchHeadphoneRemoteKeys(previous);
    }

    setHeadphoneRemotePower(control: number) {
        const previous = this.headphoneRemoteKeys;
        this.headphoneRemotePowerControl = control;
        this.latchHeadphoneRemoteKeys(previous);
    }

    readHeadphoneRemoteLatch(clear: boolean) {
        const latch = this.headphoneRemoteLatch;
        if (clear) this.headphoneRemoteLatch = undefined;
        return latch;
    }

    private latchHeadphoneRemoteKeys(previous: number) {
        const keys = this.headphoneRemoteKeys;
        if (previous === keys) return;
        const latch = this.headphoneRemoteLatch ??= {make: 0, break: 0, press: 0, release: 0};
        latch.make |= keys & ~previous;
        latch.break |= previous & ~keys;
        latch.press |= keys;
        latch.release |= ~keys & headphoneRemoteKeyMask;
    }
	
	get currentThread() { return this.threadManager.current; }
	get currentState() { return this.currentThread.state; }
	get currentInstructionCache() { return this.currentState.icache; }

	init(interruptManager: InterruptManager, display: IPspDisplay, controller: IPspController, gpu: PspGpu, memoryManager: MemoryManager, threadManager: ThreadManager, audio: PspAudio, memory: Memory, fileManager: FileManager, rtc: PspRtc, callbackManager: CallbackManager, moduleManager: ModuleManager, config: Config, interop: Interop, netManager: NetManager, battery: Battery) {
		this.interruptManager = interruptManager;
		this.display = display;
		this.controller = controller;
		this.gpu = gpu;
		this.memoryManager = memoryManager;
		this.threadManager = threadManager;
		this.audio = audio;
		this.memory = memory;
		this.fileManager = fileManager;
		this.rtc = rtc;
		this.callbackManager = callbackManager;
		this.moduleManager = moduleManager;
		this.config = config;
		this.interop = interop;
		this.netManager = netManager;
		this.battery = battery;
        this.compiledSdkVersion = 0;
        this.compilerVersion = 0;
	}
}
