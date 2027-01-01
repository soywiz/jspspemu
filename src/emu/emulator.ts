import "./global"

import { GpuStats } from '../core/gpu/gpu_stats';
import {
    DomHelp,
    logger,
    loggerPolicies, mac2string, Microtask, PromiseFast,
    Signal1,
    Signal2
} from "../global/utils";
import {EmulatorContext, type HeadphoneRemoteInput} from "./context";
import {MathUtils} from "../global/math";
import {create as createMemory, getMemoryInstance, Memory} from "../core/memory";
import {requiresExtendedRam} from "../format/game_info";
import {PspRtc} from "../core/rtc";
import {InterruptManager} from "../core/interrupt";
import {PspAudio} from "../core/audio";
import {CameraPort} from "../core/camera";
import {MicrophonePort} from "../core/microphone";
import {GpsPort} from "../core/gps";
import type {InfraredTransmission} from "../core/infrared";
import {type DisplayCanvas, PspDisplay} from "../core/display";
import {Battery, type BatteryInfo} from "../core/battery";
import {PspController} from "../core/controller";
import {Config} from "../hle/config";
import {registerModulesAndSyscalls} from "../hle/pspmodules";
import {InitForKernel} from "../hle/module/InitForKernel";
import {Psf} from "../format/psf";
import {
    AsyncStream,
    BufferedAsyncStream,
    FileAsyncStream,
    MemoryAsyncStream,
    Stream,
    UrlAsyncStream
} from "../global/stream";
import {detectFormatAsync, detectPspExecutableFormat} from "../format/format";
import {Chd} from "../format/chd";
import {Cso} from "../format/cso";
import {Pbp, PbpNames} from "../format/pbp";
import {unwrapPspExecutable} from "../hle/elf_crypted_prx";
import {Zip} from "../format/zip";
import {Iso} from "../format/iso";
import {ElfPspModuleInfoAtributesEnum, PspElfLoader, PspModuleState} from "../hle/elf_psp";
import {DisplayFrameState, OptimizedBatch, OptimizedDrawBuffer} from "../core/gpu/gpu_vertex";
import {MemoryManager} from "../hle/manager/memory";
import {FileManager, Uri} from "../hle/manager/file";
import {PspGpu} from "../core/gpu/gpu_core";
import {CpuConfig, SyscallManager} from "../core/cpu/cpu_core";
import {GuestDebugger, type GuestBreakpointHit} from "../core/cpu/guest_debugger";
import {DataCacheOperation} from "../core/cpu_data_cache";
import {MediaEngine} from "../core/media_engine";
import {PspThreadAttributes, Thread, ThreadManager} from "../hle/manager/thread";
import {registerStateCallback} from "../global/state_callback";
import {NetManager} from "../hle/manager/net";
import type {SharedGameLaunch} from './game_sharing';
import {ModuleManager} from "../hle/manager/module";
import {MountableVfs} from "../hle/vfs/vfs_mountable";
import {CallbackManager} from "../hle/manager/callback";
import {Interop} from "../hle/manager/interop";
import {sceSyscon_driver} from '../hle/module/sceSyscon';
import {sceHprm} from '../hle/module/sceHprm';
import {sceUmdUser} from '../hle/module/sceUmdUser';
import {scePower} from '../hle/module/scePower';
import {sceRtc} from '../hle/module/sceRtc';
import {sceSuspendForKernel} from '../hle/module/sceSuspendForKernel';
import {sceReg} from '../hle/module/sceReg';
import {indexedDbOpenAsync, type MyStorage} from '../hle/vfs/indexeddb';
import {WlanProfileStore} from '../hle/manager/wlan_profile_store';
import {memoryStickDirectories, type SaveMirror, StorageVfs} from "../hle/vfs/vfs_storage";
import {EmulatorVfs} from "../hle/vfs/vfs_emulator";
import {MemoryStickStorageVfs, MemoryStickVfs} from "../hle/vfs/vfs_ms";
import {MemoryVfs} from "../hle/vfs/vfs_memory";
import {TerminalVfs} from "../hle/vfs/vfs_terminal";
import {UriDirectoryReader, UriVfs} from "../hle/vfs/vfs_uri";
import {ZipVfs} from "../hle/vfs/vfs_zip";
import {FileOpenFlags, ProxyVfs, Vfs} from "../hle/vfs/vfs";
import {IsoVfs} from "../hle/vfs/vfs_iso";
import {Html5Gamepad} from "../html5/Html5Gamepad";
import {Html5Keyboard} from "../html5/Html5Keyboard";
import {SceKernelErrors} from "../hle/SceKernelErrors";
import {LoadExecApiType} from "../hle/loadExecApiType";
import {SaveState} from "./save_state";
import {decodeState, encodeState, legacyStateBackends, portableWasmResumeKey, prepareStateResources, StateBindings} from "./persistent_state";
import {waitAsync} from "../global/async";
import {sha1Hash} from "../hle/manager/hash";
import {FileNotFoundError} from "../hle/vfs/errors";
import {captureRecentWasmResumeProfile, captureSavedWasmResumeProfile, captureWasmFollowup, captureWasmResumeProfile,
    mergePortableWasmResumeProfile, prepareWasmBootProfile, readPortableWasmResumeProfile,
    readWasmResumeProfile, replaceWasmResumeProfile} from "./wasm_resume_profiles";
import type {WasmCompileRegion} from "../core/cpu/cpu_wasm_blocks";
import {sceUtility} from "../hle/module/sceUtility";

const console = logger.named('emulator');
export const saveStateSlots: readonly number[] = [1, 2, 3, 4, 5];
const stateRoot = 'PSP/SAVESTATES/';
const portableResumeLookupBudgetMs = 12;
const virtualGameDirectory = 'ms0:/PSP/GAME/virtual';
const discGameDirectory = 'disc0:/PSP_GAME/USRDIR';
type StateBoundaryResult = {vblankEnd: boolean; time: number; frame?: DisplayFrameState} | void;

interface ExecutableBootOptions {
    guestArguments?: Uint8Array;
    fromBuffer?: boolean;
    replacing?: boolean;
    wrappedModuleAttributes?: number;
    resumeState?: ArrayBuffer;
}

export class Emulator {
    onGuestBreakpoint?: (hit: GuestBreakpointHit) => void;
    private readonly guestDebugger = new GuestDebugger(hit => {
        this.setPaused(true);
        this.onGuestBreakpoint?.(hit);
    });

    debugBreakpoints(addresses?: number[]) {
        const state = this.guestDebugger.breakpoints(addresses);
        this.threadManager.instructionCache.guestDebugger = this.guestDebugger.active ? this.guestDebugger : undefined;
        return state;
    }

    stepGuestInstruction() {
        this.guestDebugger.step();
        this.threadManager.instructionCache.guestDebugger = this.guestDebugger;
    }
    private static readonly finishStartup = registerStateCallback('emulator.finishStartup',
        ({thread, init}: {thread: Thread; init: InitForKernel}) => {
            init.clearBootFileName();
            if (!thread.isKernelMode) {
                thread.delete();
                thread.manager.threadUids.remove(thread.id);
            }
        });
	// @ts-ignore
    public context: EmulatorContext;
    showSystemMessage?: EmulatorContext['showSystemMessage'];
    dismissSystemMessages?: () => void;
	public memory: Memory;
    // @ts-ignore
	private memoryManager: MemoryManager;
    // @ts-ignore
	private rtc: PspRtc;
    // @ts-ignore
	private interruptManager: InterruptManager;
    // @ts-ignore
	fileManager: FileManager;
	audio: PspAudio = new PspAudio();
    readonly camera = new CameraPort();
    readonly microphone = new MicrophonePort();
    readonly gps = new GpsPort();
    readonly onInfraredTransmission = new Signal1<InfraredTransmission>();
    // @ts-ignore
	canvas: DisplayCanvas;
    // @ts-ignore
	webgpu_canvas: DisplayCanvas;
    // @ts-ignore
	display: PspDisplay;
    // @ts-ignore
	public gpu: PspGpu;
	public gpuStats: GpuStats = new GpuStats();
	public battery = new Battery();
    // @ts-ignore
	public controller: PspController;
    // @ts-ignore
	private syscallManager: SyscallManager;
    // @ts-ignore
	private threadManager: ThreadManager;
    // @ts-ignore
	private netManager: NetManager;
    // @ts-ignore
	private moduleManager: ModuleManager;
    // @ts-ignore
	private ms0Vfs: MountableVfs;
    // @ts-ignore
	private callbackManager: CallbackManager;
    // @ts-ignore
	private interop: Interop;
    // @ts-ignore
	private storageVfs: StorageVfs;
    private registryDatabase?: Promise<MyStorage>;
    private httpCookieDatabase?: Promise<MyStorage>;
    private wlanProfileDatabase?: Promise<MyStorage>;
	private readonly wlanProfileStores = new WeakMap<Config, WlanProfileStore>();
	public config: Config = new Config();
	public cpuConfig = new CpuConfig()
    // @ts-ignore
	emulatorVfs: EmulatorVfs;

	// Interpreted
	get interpreted() { return this.cpuConfig.interpreted }
    set interpreted(value: boolean) { this.cpuConfig.interpreted = value }

    setNickname(nickname: string) {
        this.config.nickname = nickname;
        if (this.netManager) this.netManager.adhocNickname = nickname;
    }

    setFastForward(enabled: boolean) {
        const {threadManager, gpu} = this;
        threadManager.clock.setFastForward(enabled, () => {
            // A submitted draw finishes on the host. Running guest timers
            // ahead while waiting for it can skip seconds between two flips.
            if (!gpu.renderPending) return false;
            gpu.waitForRender().thenFast(() => threadManager.eventOcurred());
            return true;
        });
    }

    private pauseRequested = false;
    private playerPause?: {startedAt: number; resumeDispatch: () => void};

    setPaused(paused: boolean) {
        if (!paused) this.guestDebugger.resume();
        this.pauseRequested = paused;
        this.updatePlayerPause();
    }

    private updatePlayerPause() {
        const pause = this.playerPause;
        if (!this.threadManager?.running || this.pauseRequested === !!pause) return;
        const {clock} = this.threadManager;
        if (this.pauseRequested) {
            // An in-flight snapshot may still need a guest timer to finish I/O.
            if (this.stateOperationRunning) return;
            this.playerPause = {startedAt: performance.now(), resumeDispatch: this.threadManager.pauseForSnapshot()};
            clock.setPlayerPaused(true);
            this.controller.pauseHostSampling();
        } else if (pause) {
            this.playerPause = undefined;
            clock.setPlayerPaused(false);
            if (!this.isPowerSuspended) this.controller.resumeHostSampling(performance.now() - pause.startedAt);
            pause.resumeDispatch();
        }
    }

    private readonly automaticRam: boolean;
	constructor(memory?: Memory, private readonly storageKey = 'psp_storage', private readonly followHostTime = false) {
        this.automaticRam = !memory;
        this.memory = memory ?? getMemoryInstance();
        const usbConnectionChanged = () => this.context?.usb?.updateState();
        this.camera.onConnectionChanged = usbConnectionChanged;
        this.camera.onInput = connected => this.context?.usbCam?.receiveStillInput(connected);
        this.microphone.onConnectionChanged = usbConnectionChanged;
	}

    private readonly savedStates = new Map<number, ArrayBuffer | {state: SaveState, time: number, vblankEnd: boolean, frame?: DisplayFrameState}>();
    private stateOperationRunning = false;
    private persistentState?: {game: string, directory: string, bindings: StateBindings, available: Map<number, string>};
    private launchStateGame?: string;
    private wasmResume?: AbortController;
    private powerSleep?: {
        startedAt: number; rtcStartedAt: number; waitingForVblankEnd: boolean;
        resumeDispatch: () => void; alarmTimer?: ReturnType<typeof setTimeout>;
    };
    captureDisplayFrame?: () => DisplayFrameState | undefined;
    restoreDisplayFrame?: (frame: DisplayFrameState | undefined) => void | Promise<void>;
    prepareDisplaySave?: () => Promise<boolean>;
    prepareDisplayRestore?: (preserveVram?: boolean) => Promise<void>;
    onRuntimeStarted?: () => void;
    onStateSlotsChanged?: () => void;
    onStandby?: () => void;
    persistSaveStates = typeof indexedDB !== 'undefined';
    saveMirror?: SaveMirror;

    get hasSavedState() { return this.hasStateInSlot(1); }

    hasStateInSlot(slot: number) { return this.savedStates.has(slot) || (this.persistentState?.available.has(slot) ?? false); }

    private stateFile(game: string, slot: number) {
        // Keep the original file name so existing states appear in slot 1.
        return game + (slot === 1 ? '' : `-slot-${slot}`) + '.state';
    }

    private stateReferences() {
        return {
            canvas: this.canvas, webgpuCanvas: this.webgpu_canvas, symbols: this.context.symbolLookup, cpuConfig: this.cpuConfig,
            mediaEngineCpuConfig: this.context.mediaEngine.cpuConfig, mediaEngineInstructionCache: this.context.mediaEngine.instructionCache,
            gpuStats: this.gpuStats, drawBatches: this.gpu.onDrawBatches, storage: this.storageVfs,
            audioStart: this.audio.onStart, audioStop: this.audio.onStop, audioData: this.audio.onPlayDataAsync,
            stdout: this.context.onStdout, stderr: this.context.onStderr, exitPromise: this.threadManager.exitPromise,
            invalidateAll: this.memory.invalidateDataAll, invalidateRange: this.memory.invalidateDataRange,
            inputs: this.controller.hostInputContributors,
            moduleInitialized: this.moduleManager.onModuleInitialized,
            camera: this.camera,
            microphone: this.microphone,
            gps: this.gps,
        };
    }

    async saveState(slot = 1) {
        this.checkStateSlot(slot);
        await this.runStateOperation(async () => {
            const persistent = this.persistentState;
            const storage = this.storageVfs;
            let data: ArrayBuffer | undefined;
            let captured = false;
            let warmup: AbortController | undefined;
            let recent: ReturnType<typeof captureRecentWasmResumeProfile>;
            let profile: ReturnType<typeof captureSavedWasmResumeProfile>;
            try {
                await this.atStateBoundary(vblankEnd => {
                    const time = performance.now();
                    this.memory.flushVramWrites();
                    this.gpu.materializeBatchTextures();
                    const frame = this.captureDisplayFrame?.();
                    const cache = this.threadManager.instructionCache;
                    try {
                        if (persistent) {
                            if (this.cpuConfig.backend === 'wasm') recent = captureRecentWasmResumeProfile(cache);
                            data = encodeState(this.context, persistent.bindings, persistent.game, time, vblankEnd, frame,
                                this.moduleManager.initializedModules, recent);
                        }
                    } finally {
                        // Keep a fallback until the card write commits. Reuse the encoded bytes unless
                        // restoring them would need to reopen files on a potentially unavailable card.
                        if (data && !storage.getOpenFileEntries().length) {
                            this.savedStates.set(slot, data);
                        } else {
                            const state = new SaveState(this.context, Object.values(this.stateReferences()));
                            this.savedStates.set(slot, {state, time, vblankEnd, frame});
                        }
                        captured = true;
                    }
                    if (data && recent && typeof indexedDB !== 'undefined') {
                        this.wasmResume?.abort();
                        warmup = this.wasmResume = new AbortController();
                        if (!this.pauseRequested) profile = captureSavedWasmResumeProfile(cache, this.display, warmup.signal);
                    }
                }, this.prepareDisplaySave);
                if (persistent && data) {
                    const path = persistent.directory + this.stateFile(persistent.game, slot);
                    await storage.replaceFilesAsync([{path, data}]);
                    if (!warmup && this.persistentState === persistent) this.wasmResume?.abort();
                    if (typeof indexedDB !== 'undefined') {
                        const localProfile = replaceWasmResumeProfile(`${persistent.game}:${slot}`, recent, warmup?.signal, profile);
                        if (recent) await localProfile;
                    }
                    persistent.available.set(slot, path);
                    if (this.persistentState === persistent) this.savedStates.delete(slot);
                } else if (this.canvas) {
                    throw new Error('Persistent storage is unavailable for this launch.');
                }
            } catch (error) {
                warmup?.abort();
                if (!captured) throw error;
                console.warn('Could not write save state to Memory Stick', error);
                throw new Error('State saved for this session only. It could not be written to the Memory Stick.');
            }
        });
    }

    captureRestartState() {
        return this.runStateOperation(async () => {
            const persistent = this.persistentState;
            if (!persistent) throw new Error('Save states are unavailable for this launch.');
            if (persistent.game !== this.launchStateGame) {
                throw new Error('The active PSP executable has changed. Return to the game launcher before changing execution settings.');
            }
            const paused = this.pauseRequested;
            // A paused guest may still need to finish a GE list or an I/O callback.
            if (paused) this.setPaused(false);
            let data!: ArrayBuffer;
            try {
                await this.atStateBoundary(vblankEnd => {
                    const time = performance.now();
                    this.memory.flushVramWrites();
                    this.gpu.materializeBatchTextures();
                    const recent = this.cpuConfig.backend === 'wasm'
                        ? captureRecentWasmResumeProfile(this.threadManager.instructionCache) : undefined;
                    data = encodeState(this.context, persistent.bindings, persistent.game, time, vblankEnd,
                        this.captureDisplayFrame?.(), this.moduleManager.initializedModules, recent);
                }, this.prepareDisplaySave);
                return data;
            } finally {
                if (paused) this.setPaused(true);
            }
        });
    }

    async loadState(slot = 1) {
        this.checkStateSlot(slot);
        await this.restoreState(slot);
    }

    restoreSnapshot(data: ArrayBuffer) { return this.restoreState(undefined, data, true); }

    private async restoreState(slot?: number, resumeState?: ArrayBuffer, learnPortableSnapshot = false) {
        await this.runStateOperation(async () => {
            const context = this.context;
            const snapshot = slot === undefined ? resumeState : this.savedStates.get(slot);
            const saved = snapshot instanceof ArrayBuffer ? undefined : snapshot;
            const persistent = this.persistentState;
            const storage = this.storageVfs;
            if (slot !== undefined && !snapshot && !persistent?.available.has(slot)) throw new Error(`Save a state in slot ${slot} first.`);
            if (resumeState && !persistent) throw new Error('Save states are unavailable for this launch.');
            this.wasmResume?.abort();
            const canWarmup = persistent && this.cpuConfig.backend === 'wasm' && this.cpuConfig.compileWasmRegions;
            const portableKey = canWarmup && resumeState && learnPortableSnapshot
                ? portableWasmResumeKey(resumeState, persistent.game) : undefined;
            const resumeKey = canWarmup && slot !== undefined ? `${persistent.game}:${slot}` : portableKey;
            const warmup = this.wasmResume = canWarmup && (resumeKey || resumeState) ? new AbortController() : undefined;
            const cache = this.threadManager.instructionCache;
            let activateWarmup: (() => void) | undefined, memoryRestored = false;
            const prepareWarmup = (batches: WasmCompileRegion[][] | undefined) => {
                if (activateWarmup || !warmup || warmup.signal.aborted || !batches?.length) return;
                activateWarmup = cache.prepareWasmResume(batches, warmup.signal);
                if (memoryRestored) activateWarmup?.();
            };
            const portableProfile = portableKey && persistent
                ? readPortableWasmResumeProfile(portableKey, persistent.game) : undefined;
            if (!portableProfile && resumeKey) void readWasmResumeProfile(resumeKey).then(prepareWarmup).catch(() => undefined);
            let readEmbeddedProfile: (() => WasmCompileRegion[][] | undefined) | undefined;
            let relatedProfile: WasmCompileRegion[][] | undefined;
            const preparePortableWarmup = warmup ? (readProfile: () => WasmCompileRegion[][] | undefined) => {
                if (portableProfile) {
                    readEmbeddedProfile = readProfile;
                    return;
                }
                // Use the available hints even if the local lookup is still pending.
                void Promise.resolve().then(() => {
                    if (!activateWarmup && !warmup.signal.aborted) prepareWarmup(readProfile());
                }).catch(() => undefined);
            } : undefined;
            let data = snapshot instanceof ArrayBuffer ? snapshot : undefined;
            let files: Awaited<ReturnType<typeof prepareStateResources>>['files'] | undefined, applied = false;
            try {
                if (!snapshot && persistent && slot !== undefined) {
                    try { data = await storage.readAllAsync(persistent.available.get(slot)!); }
                    catch (error) {
                        if (error instanceof FileNotFoundError) persistent.available.delete(slot);
                        throw error;
                    }
                }
                const resources = data && persistent ? await prepareStateResources(data, persistent.game, storage, preparePortableWarmup) : undefined;
                files = resources?.files;
                if (portableProfile) {
                    // Use the time spent reopening resources for the lookup,
                    // then limit any extra wait before restoring the game.
                    await Promise.race([portableProfile, waitAsync(portableResumeLookupBudgetMs).then(() => undefined)]).then(learned => {
                        const embedded = readEmbeddedProfile?.();
                        if (!embedded && learned?.exact === false) relatedProfile = learned.batches;
                        prepareWarmup(learned?.exact ? mergePortableWasmResumeProfile(embedded, learned.batches) : embedded ?? relatedProfile);
                    }).catch(() => undefined);
                }
                if (context !== this.context) throw new Error('The active game changed.');
                await this.atStateBoundary(async () => {
                    for (const name of resources?.modules ?? []) this.moduleManager.getByName(name);
                    const vram = this.memory.physicalViewRange(Memory.DEFAULT_FRAME_ADDRESS, Memory.EDRAM_SIZE);
                    const checkpoint = saved ? {...saved, restore: () => saved.state.restore()} :
                        decodeState(data!, persistent!.bindings, persistent!.game, files, vram);
                    const channels = this.audio.playingChannels.elements.slice();
                    if (this.prepareDisplayRestore) await this.prepareDisplayRestore();
                    const launchDirectory = this.fileManager.cwd.path;
                    const nickname = this.config.nickname;
                    context.http?.disconnectTls();
                    sceUtility.cancelGameSharing(context);
                    this.gpu.releaseBatchTextures();
                    this.memory.discardPendingVramWrites();
                    checkpoint.restore();
                    this.setNickname(nickname);
                    context.http?.disconnectTls();
                    // Older states recorded the virtual homebrew path even for UMD boots.
                    if (launchDirectory === discGameDirectory && this.fileManager.cwd.path === virtualGameDirectory) {
                        this.fileManager.cwd = new Uri(launchDirectory);
                    }
                    this.camera.close();
                    context.camera = this.camera;
                    context.usbCam?.restoreCamera();
                    this.microphone.close();
                    context.microphone = this.microphone;
                    this.gps.close();
                    context.gps = this.gps;
                    context.usbGps?.restorePositionSource();
                    if (context.symbolLookup instanceof PspElfLoader) context.symbolLookup.restoreGuestLinkTargets();
                    this.memory.setDataCacheEnabled(this.cpuConfig.emulateDataCache);
                    this.dismissSystemMessages?.();
                    applied = true;
                    if (files) {
                        const restoredFiles = new Set(files.values());
                        for (const entry of storage.getOpenFileEntries()) if (!restoredFiles.has(entry)) entry.close();
                    }
                    this.threadManager.revalidateCodeAfterRestore();
                    memoryRestored = true;
                    activateWarmup?.();
                    if (resumeKey && warmup) {
                        captureWasmResumeProfile(resumeKey, cache, this.display, warmup.signal, relatedProfile);
                        if (!portableKey) captureWasmFollowup(resumeKey, cache, this.display, warmup.signal);
                    }
                    this.memory.invalidateDataAll.dispatch();
                    for (const channel of channels) this.audio.onStop.dispatch(channel.id);
                    for (const channel of this.audio.playingChannels.elements) this.audio.onStart.dispatch(channel.id);
                    return {vblankEnd: checkpoint.vblankEnd, time: checkpoint.time, frame: checkpoint.frame};
                });
            } finally {
                if (!memoryRestored) warmup?.abort();
                if (!applied && files) for (const file of files.values()) file.close();
            }
        });
    }

    private checkStateSlot(slot: number) {
        if (!saveStateSlots.includes(slot)) throw new RangeError('Save state slot must be between 1 and 5.');
    }

    private async runStateOperation<T>(operation: () => Promise<T>) {
        if (this.stateOperationRunning) throw new Error('A state operation is already in progress.');
        if (this.isPowerSuspended) throw new Error('Resume the PSP before saving or loading a state.');
        this.stateOperationRunning = true;
        try { return await operation(); }
        finally {
            this.stateOperationRunning = false;
            this.updatePlayerPause();
        }
    }

    private async atStateBoundary(operation: (vblankEnd: boolean) => StateBoundaryResult | Promise<StateBoundaryResult>,
                                  prepare?: () => Promise<boolean>) {
        const context = this.context;
        const timeout = performance.now() + 5000;
        await waitAsync(0);
        // A game can start another frame as soon as the WebGPU readback finishes.
        // Let pending callbacks drain without scheduling more guest work.
        let resume: (() => void) | undefined;
        try {
            while (true) {
                if (this.frameRequest === undefined || context !== this.context ||
                        !context.symbolLookup || this.threadManager.exitPromise.settled) {
                    throw new Error('Start a game before saving or loading a state.');
                }
                if (this.netManager.hasActiveRelay) throw new Error('Save states are unavailable during network play.');
                const renderPending = this.gpu.renderPending;
                const hostWork = PromiseFast.hasPendingHostWork;
                // A media or I/O completion can also be waiting for a guest timer.
                if (hostWork && resume) {
                    resume();
                    resume = undefined;
                }
                // A runnable thread queues its next slice before yielding. Pause
                // dispatch so the queued callbacks can drain even between draws.
                const draining = renderPending || Microtask.callbacks.length > 0;
                if (draining && !hostWork) resume ??= this.threadManager.pauseForSnapshot();
                if (!draining && !hostWork && !this.gpu.freezing.value) {
                    if (prepare || this.prepareDisplayRestore) resume ??= this.threadManager.pauseForSnapshot();
                    if (!prepare || await prepare()) break;
                    resume?.();
                    resume = undefined;
                }
                if (performance.now() >= timeout) throw new Error('The game is busy. Try again in a moment.');
                // Polling can always hit the next frame when a game submits
                // a new display list immediately after sceGeDrawSync.
                const sync = prepare && !resume && context.ge.waitForSnapshotSync?.();
                await (sync || waitAsync(16));
            }
            const vblankEnd = this.display.pauseHostTimers();
            this.controller.pauseHostSampling();
            const clock = this.threadManager.clock;
            const wasIdle = clock.isIdle;
            clock.leaveIdle();
            let restored;
            try {
                restored = await operation(vblankEnd);
                if (restored) {
                    const frame = restored.frame;
                    await this.restoreDisplayFrame?.(frame && {...frame, scanout: this.display.getFrameBuffer(false)});
                }
            } finally {
                const rewindMs = restored ? performance.now() - restored.time : 0;
                if (restored) {
                    this.display.restoreClock(clock, restored.time);
                    this.context.rtc.restoreClock(clock);
                    clock.resetHostTiming();
                    this.threadManager.eventOcurred();
                }
                else if (wasIdle) clock.idle();
                this.display.resumeHostTimers(restored?.vblankEnd ?? vblankEnd, rewindMs);
                this.controller.resumeHostSampling(rewindMs);
            }
        } finally {
            resume?.();
        }
    }

    stop() {
        this.guestDebugger.clear();
        this.wasmResume?.abort();
        this.wasmResume = undefined;
        const sleep = this.powerSleep;
        this.powerSleep = undefined;
        if (sleep?.alarmTimer !== undefined) clearTimeout(sleep.alarmTimer);
        this.camera.close();
        this.microphone.close();
        this.gps.close();
        this.battery.acChargingAllowed = true;
        this.battery.usbChargingAllowed = undefined;
        this.battery.usbPower = false;
        this.dismissSystemMessages?.();
        this.savedStates.clear();
        this.persistentState = undefined;
        if (this.frameRequest === undefined) return
        cancelAnimationFrame(this.frameRequest)
        this.frameRequest = undefined
        this.controller?.unregister()
        this.display.unregister()
        this.gpu.unregister()
        this.audio.unregister()
        this.context.http?.stop();
        sceUtility.cancelGameSharing(this.context);
        this.threadManager.unregister()
        sleep?.resumeDispatch();
        this.playerPause?.resumeDispatch();
        this.playerPause = undefined;
        this.netManager.leaveAdhocGroup()
        this.netManager.leaveInfrastructure()
	}

    private frameRequest: number | undefined
    private doFrame = () => {
        this.frameRequest = requestAnimationFrame(this.doFrame)
        Microtask.queueExecuteNow(() => {
            if (this.isPowerSuspended || this.playerPause) return;
            this.display.frame()
            this.audio.frame()
            this.threadManager.frame()
        })
    }

    start() {
        this.startRuntime(false);
    }

    get isPowerSuspended() { return this.powerSleep !== undefined; }

    pressPowerSwitch() {
        if (!this.threadManager?.running) return;
        this.moduleManager.getByName('scePower').getInstance(scePower)!.pressPowerSwitch();
    }

    private preparePowerTransition(saveEdram: boolean) {
        if (this.stateOperationRunning || this.context.ge.finishRenderTargetWrites() || this.gpu.renderPending) return false;
        const power = this.moduleManager.getByName('scePower').getInstance(scePower)!;
        power.freezeSystemEvents();
        const prepareMemory = () => {
            power.suspendSystemEventsPhase0();
            this.memory.maintainDataCache(DataCacheOperation.WritebackInvalidate);
            this.memory.invalidateDataAll.dispatch();
        };
        if (saveEdram) this.memoryManager.volatileMemory.saveEdramForSuspend(this.memory, prepareMemory);
        else prepareMemory();
        this.dispatchPowerHandlers(true);
        return true;
    }

    private enterPowerStandby() {
        if (!this.preparePowerTransition(false)) return false;
        this.threadManager.clock.setPowerSuspended(true);
        this.threadManager.exitGame();
        this.stop();
        this.onStandby?.();
        return true;
    }

    private enterPowerSuspend(armAlarm: boolean) {
        if (!this.preparePowerTransition(true)) return false;
        this.powerSleep = {
            startedAt: performance.now(),
            rtcStartedAt: Date.now(),
            waitingForVblankEnd: this.display.pauseHostTimers(),
            resumeDispatch: this.threadManager.pauseForSnapshot(),
        };
        this.controller.pauseHostSampling();
        for (const channel of this.audio.playingChannels.elements) this.audio.onStop.dispatch(channel.id);
        this.threadManager.clock.setPowerSuspended(true);
        if (armAlarm) this.armSuspendAlarm();
        return true;
    }

    private get rtcAlarmModule() {
        if (this.moduleManager.initializedModules.includes('sceRtc')) {
            return this.moduleManager.getByName('sceRtc').getInstance(sceRtc);
        }
    }

    private armSuspendAlarm() {
        const sleep = this.powerSleep!;
        const delay = this.rtcAlarmModule?.alarmMicrosecondsRemaining();
        if (delay === undefined) return;
        const check = () => {
            if (sleep !== this.powerSleep) return;
            const remaining = delay - (Date.now() - sleep.rtcStartedAt) * 1000;
            if (remaining > 0) sleep.alarmTimer = setTimeout(check, Math.min(86_400_000, Math.ceil(remaining / 1000)));
            else this.moduleManager.getByName('scePower').getInstance(scePower)!.resumeFromSuspend();
        };
        sleep.alarmTimer = setTimeout(check, Math.min(86_400_000, Math.ceil(delay / 1000)));
    }

    private leavePowerSuspend() {
        const sleep = this.powerSleep;
        if (!sleep) return 0;
        this.powerSleep = undefined;
        if (sleep.alarmTimer !== undefined) clearTimeout(sleep.alarmTimer);
        const elapsed = performance.now() - sleep.startedAt;
        this.rtc.advanceDuringSuspend(Math.max(0, Date.now() - sleep.rtcStartedAt) * 1000);
        this.threadManager.clock.setPowerSuspended(false);
        this.dispatchPowerHandlers(false);
        this.memoryManager.volatileMemory.restoreEdramAfterSuspend(this.memory, () => {
            this.moduleManager.getByName('scePower').getInstance(scePower)!.resumeSystemEventsPhase0();
        });
        this.display.resumeHostTimers(sleep.waitingForVblankEnd, elapsed);
        if (this.playerPause) this.playerPause.startedAt = sleep.startedAt;
        else this.controller.resumeHostSampling(elapsed);
        for (const channel of this.audio.playingChannels.elements) this.audio.onStart.dispatch(channel.id);
        this.rtcAlarmModule?.updateAlarmAfterWake();
        sleep.resumeDispatch();
        return this.display.nextVblankEndDelay();
    }

    private dispatchPowerHandlers(suspending: boolean) {
        if (!this.moduleManager.initializedModules.includes('sceSuspendForKernel')) return;
        const suspend = this.moduleManager.getByName('sceSuspendForKernel').getInstance(sceSuspendForKernel)!;
        const worker = this.threadManager.create('ScePowerSwitch', 0, 4, 0x1000,
            PspThreadAttributes.Kernel, this.memoryManager.kernelPartition);
        try {
            if (suspending) suspend.sceKernelDispatchSuspendHandlers(worker.state, 0);
            else suspend.sceKernelDispatchResumeHandlers(worker.state, 0);
        } finally {
            worker.delete();
        }
    }

    setBatteryInfo(info: BatteryInfo) {
        const {battery} = this;
        const wasAcSupplied = battery.isAcSupplied;
        const wasPresent = battery.isPresent;
        const wasLow = battery.isLowBattery;
        const previousPercent = battery.percent;
        if (info.present !== undefined) battery.present = info.present;
        battery.charging = info.charging;
        battery.acSupplied = info.acSupplied;
        battery.level = info.level;
        battery.lifetime = info.lifetime;
        const acChanged = battery.isAcSupplied !== wasAcSupplied;
        const presenceChanged = battery.isPresent !== wasPresent;
        const lowChanged = battery.isLowBattery !== wasLow;
        if (!this.threadManager?.running || !(acChanged || presenceChanged || lowChanged || previousPercent !== battery.percent)) return;
        const modules = this.moduleManager.initializedModules;
        if ((acChanged || lowChanged) && modules.includes('sceSyscon_driver')) {
            this.moduleManager.getByName('sceSyscon_driver').getInstance(sceSyscon_driver)!.batteryChanged(acChanged, lowChanged);
        }
        if (presenceChanged || modules.includes('scePower')) {
            this.moduleManager.getByName('scePower').getInstance(scePower)!.batteryChanged(acChanged, wasPresent);
        }
    }

    setUsbHostConnection(connected: boolean, powered = connected) {
        this.context.usbHostConnection = {connected, powered: connected && powered};
        if (this.context.usb) this.context.usb.updateState();
        else if (this.moduleManager?.initializedModules.includes('scePower')) {
            this.moduleManager.getByName('scePower').getInstance(scePower)!.updateUsbCharging();
        }
    }

    setHeadphoneConnection(connected: boolean) {
        if (Boolean(this.context.headphoneConnected) === connected) return;
        this.context.headphoneConnected = connected;
        if (!this.threadManager?.running) return;
        const modules = this.moduleManager.initializedModules;
        if (modules.includes('sceSyscon_driver')) {
            this.moduleManager.getByName('sceSyscon_driver').getInstance(sceSyscon_driver)!.headphoneConnectionChanged(connected);
        }
        if (modules.includes('sceHprm')) {
            this.moduleManager.getByName('sceHprm').getInstance(sceHprm)!.headphoneConnectionChanged(connected);
        }
    }

    setHeadphoneRemoteInput(input: HeadphoneRemoteInput | undefined) {
        const previousWakeup = this.context.headphoneRemote?.wakeup ?? false;
        this.context.setHeadphoneRemoteInput(input);
        const wakeup = input?.wakeup ?? false;
        if (wakeup === previousWakeup || !this.threadManager?.running) return;
        if (this.moduleManager.initializedModules.includes('sceSyscon_driver')) {
            this.moduleManager.getByName('sceSyscon_driver').getInstance(sceSyscon_driver)!.headphoneRemoteWakeupChanged(wakeup);
        }
    }

    private startRuntime(replaceProgram: boolean, mainRamSize?: number) {
        const previous = replaceProgram ? this.context : undefined;
        const contributors = previous ? this.controller.getContributors() : [new Html5Gamepad(), new Html5Keyboard()];
        this.stop()
        // LoadExec resets the kernel and CPU memory. Games can pass data to the new program in EDRAM.
        const edram = previous && this.memory.readArrayBuffer(Memory.DEFAULT_FRAME_ADDRESS, Memory.EDRAM_SIZE);
        this.memory.reset(mainRamSize)
        if (this.cpuConfig.backend === 'wasm') this.memory.enableWasmMemory(false)
        if (edram) this.memory.writeBytes(Memory.DEFAULT_FRAME_ADDRESS, edram);
        this.memory.setDataCacheEnabled(this.cpuConfig.emulateDataCache);
        this.context = new EmulatorContext(this.onInfraredTransmission)
        this.context.setPowerDevice(armAlarm => this.enterPowerSuspend(armAlarm), () => this.leavePowerSuspend(), () => this.enterPowerStandby());
        this.context.setRegistryStorage(() => this.registryDatabase ??=
            indexedDbOpenAsync(this.storageKey + '_registry', 3, ['items']).catch(error => {
                this.registryDatabase = undefined;
                throw error;
            }));
        this.context.setHttpCookieStorage(() => this.httpCookieDatabase ??=
            indexedDbOpenAsync(this.storageKey + '_http_cookies', 3, ['items']).catch(error => {
                this.httpCookieDatabase = undefined;
                throw error;
            }));
        if (typeof indexedDB !== 'undefined') {
            let profiles = this.wlanProfileStores.get(this.config);
            if (!profiles) {
                profiles = new WlanProfileStore(this.config, () => this.wlanProfileDatabase ??=
                    indexedDbOpenAsync(this.storageKey + '_wlan_profiles', 3, ['items']).catch(error => {
                        this.wlanProfileDatabase = undefined;
                        throw error;
                    }));
                this.wlanProfileStores.set(this.config, profiles);
            }
            this.context.setWlanProfileStore(profiles);
        }
        if (previous?.usbHostConnection) this.context.usbHostConnection = previous.usbHostConnection;
        if (previous?.headphoneConnected) this.context.headphoneConnected = true;
        if (previous?.headphoneRemote) this.context.headphoneRemote = {...previous.headphoneRemote};
        this.context.camera = this.camera;
        this.context.microphone = this.microphone;
        this.context.gps = this.gps;
        this.context.showSystemMessage = this.showSystemMessage;
        this.context.loadExec = (path, args, apiType) => this.replaceExecutable(path, args, apiType);
        this.context.loadExecInstalledTitle = path => this.replaceExecutable(path, undefined, LoadExecApiType.Ms2, true);
        const context = this.context;
        this.context.loadExecBuffer = (data, args, apiType) =>
            this.replaceProgram(context, data, `${virtualGameDirectory}/EBOOT.ELF`, args, {apiType, fromBuffer: true});
        if (previous) {
            this.context.onStdout = previous.onStdout;
            this.context.onStderr = previous.onStderr;
            this.context.inheritUnlinkedImportReports(previous);
        }
        this.memoryManager = new MemoryManager(this.context.kernelObjects, this.memory.mainRamSize)
        this.interruptManager = new InterruptManager()
        this.syscallManager = new SyscallManager(this.context)
        this.fileManager = previous?.fileManager ?? new FileManager()
        this.interop = new Interop()
        this.callbackManager = new CallbackManager(this.interop, this.context.kernelObjects)
        this.threadManager = new ThreadManager(this.memory, this.interruptManager, this.callbackManager, this.memoryManager,
            this.syscallManager, this.cpuConfig, this.followHostTime || !!this.canvas)
        if (this.guestDebugger.active) this.threadManager.instructionCache.guestDebugger = this.guestDebugger;
        this.context.mediaEngine = new MediaEngine(this.memory, this.syscallManager, this.threadManager.clock, this.audio);
        this.memory.wordMmio = this.context.mediaEngine;
        if (previous) {
            this.threadManager.exitPromise = previous.threadManager.exitPromise;
            this.threadManager.exitResolve = previous.threadManager.exitResolve;
        }
        // Frame limiters compare RTC ticks with vblank. Both need the same
        // microsecond timebase even when the browser samples input on host time.
        this.rtc = new PspRtc(this.threadManager.clock)
        const controllerClock = this.canvas ? undefined : this.threadManager.clock;
        this.controller = new PspController(controllerClock, held => {
            const {moduleManager} = context;
            if (moduleManager.initializedModules.includes('scePower')) {
                moduleManager.getByName('scePower').getInstance(scePower)!.holdSwitchChanged(held);
            }
        });
        this.controller.addContributors(...contributors)
        this.controller.register()
        this.display = new PspDisplay(this.memory, this.interruptManager, this.canvas, this.webgpu_canvas, this.threadManager.clock)
        this.gpu = new PspGpu(this.memory, this.display, this.interruptManager, this.gpuStats, this.threadManager.clock)
        if (previous?.threadManager.clock.fastForward) this.setFastForward(true);
        this.gpu.onDrawBatches.add((data, batches) => {
            if (this.onDrawBatches.length) this.onDrawBatches.dispatch(data, batches);
            else this.gpu.sync();
        });
        this.moduleManager = new ModuleManager(this.context)
        this.netManager = new NetManager()
        this.netManager.gameSharingRoom = previous?.netManager.gameSharingRoom;

        if (previous) {
            this.emulatorVfs.context = this.context;
        } else {
            this.emulatorVfs = new EmulatorVfs(this.context);
            this.ms0Vfs = new MountableVfs().mountVfs('/', new MemoryVfs());
            this.storageVfs = new StorageVfs(this.storageKey, memoryStickDirectories, this.saveMirror);
            this.fileManager.mount('host0', new MemoryVfs()).mount('flash0', new UriVfs('data/flash0'));
        }

        const memStickVfsList: Vfs[] = [this.storageVfs, this.ms0Vfs]


        const memoryStickInserted = () => this.config.memoryStickInserted;
        const memoryStickPowered = () => {
            const syscon = this.moduleManager.getByName('sceSyscon_driver').getInstance(sceSyscon_driver)!;
            return syscon.sceSysconGetMsPowerCtrl() !== 0;
        };
        const msvfs = new MemoryStickVfs(memStickVfsList, this.callbackManager, this.memory, memoryStickInserted,
            () => this.config.memoryStickFreeBytes, memoryStickPowered)
        const msstor = new MemoryStickStorageVfs(memoryStickInserted);
        this.fileManager
            .mount('fatms0', msvfs)
            .mount('ms0', msvfs)
            .mount('tty0', new TerminalVfs(text => this.context.onStdout.dispatch(text)))
            .mount('tty1', new TerminalVfs(text => this.context.onStderr.dispatch(text)))
            .mount('mscmhc0', msvfs)
            .mount('msstor', msstor)
            .mount('msstor0', msstor)
            .mount('msstor0p1', msstor)
            .mount('emulator', this.emulatorVfs)
            .mount('kemulator', this.emulatorVfs)

        registerModulesAndSyscalls(this.syscallManager, this.moduleManager)

        this.context.init(this.interruptManager, this.display, this.controller, this.gpu, this.memoryManager, this.threadManager, this.audio, this.memory, this.fileManager, this.rtc, this.callbackManager, this.moduleManager, this.config, this.interop, this.netManager, this.battery)

        // The controller refreshes after the VBlank interrupt handlers have seen the previous sample.
        this.display.vblankEnd.add(() => {
            this.controller.frame(controllerClock?.microseconds ?? this.rtc.getClockMicroseconds());
            // Let the browser deliver pending renderer and I/O replies before
            // an idle guest can run through thousands of VBlanks in one task.
            if (this.threadManager.clock.fastForward) Microtask.yieldToHost();
        })
        this.display.register()
        this.gpu.register()
        this.onRuntimeStarted?.();
        this.audio.register()
        this.threadManager.register()
        this.updatePlayerPause();

        this.doFrame()
	}

    private async replaceExecutable(path: string, args: Uint8Array | undefined, apiType?: number, installedTitle = false) {
        const previous = this.context;
        const executable = this.fileManager.resolvePath(path);
        let data: ArrayBuffer;
        try {
            const file = await this.fileManager.openAsync(executable.path, FileOpenFlags.Read, 0);
            try {
                data = await file.entry.readAllAsync();
            } finally {
                file.close();
            }
        } catch {
            return SceKernelErrors.ERROR_KERNEL_UNKNOWN_MODULE_FILE;
        }
        if (installedTitle) {
            try {
                this.validateInstalledExecutable(data);
            } catch {
                return SceKernelErrors.ERROR_KERNEL_ILLEGAL_OBJECT_FORMAT;
            }
        }
        const directory = executable.path.lastIndexOf('/');
        const cwd = new Uri(directory < 0 ? `${executable.device}:/` : executable.path.slice(0, directory + 1));
        return this.replaceProgram(previous, data, executable.path, args ?? new TextEncoder().encode(executable.path + '\0'),
            {apiType, cwd, installedTitle});
    }

    private validateInstalledExecutable(data: ArrayBuffer) {
        const file = Stream.fromArrayBuffer(data);
        let executable = file;
        if (detectPspExecutableFormat(file) !== 'elf') {
            const pbp = Pbp.fromStream(file);
            Psf.fromStream(pbp.get(PbpNames.ParamSfo));
            pbp.get(PbpNames.Icon0Png);
            pbp.get(PbpNames.Pic1Png);
            executable = Stream.fromArrayBuffer(pbp.get(PbpNames.PspData).toArrayBuffer());
        }

        // Check the module, including relocations and imports, before resetting the caller's RAM.
        const context = new EmulatorContext();
        const memory = context.memory = createMemory(this.memory.mainRamSize);
        const memoryManager = context.memoryManager = new MemoryManager(context.kernelObjects, memory.mainRamSize);
        const modules = context.moduleManager = new ModuleManager(context);
        const syscalls = new SyscallManager(context);
        memoryManager.userPartition.allocateLow(0x4000);
        const loader = new PspElfLoader(memory, memoryManager, modules, syscalls, false);
        loader.load(executable, 'root', true);
        const entry = loader.moduleInfo.pc;
        if (!entry || (entry & 3) || !memory.isValidRange(entry, 4)) throw new Error('Invalid installed PSP entry point');
        const stackSize = loader.getLifecycleThreadParameters(true)?.stackSize || 0x40000;
        memoryManager.stackPartition.allocateHigh(MathUtils.nextAligned(stackSize, 0x100), 'main-stack', 0x100);
    }

    private async replaceProgram(previous: EmulatorContext, data: ArrayBuffer, path: string, args: Uint8Array,
                                 boot: {apiType?: number; cwd?: Uri; fromBuffer?: boolean; installedTitle?: boolean}) {
        const stream = MemoryAsyncStream.fromArrayBuffer(data);
        let format: string;
        try {
            format = await detectFormatAsync(stream);
        } catch {
            return SceKernelErrors.ERROR_KERNEL_ILLEGAL_OBJECT_FORMAT;
        }
        if (!['elf', 'pbp', 'psp'].includes(format)) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_OBJECT_FORMAT;
        if (this.context !== previous || !previous.threadManager.running) return SceKernelErrors.ERROR_KERNEL_WAIT_STATUS_RELEASED;

        if (this.prepareDisplayRestore) {
            if (this.stateOperationRunning) return SceKernelErrors.ERROR_KERNEL_WAIT_STATUS_RELEASED;
            // Stop the guest and drain the renderer before resetting the shared RAM.
            this.stop();
            await this.prepareDisplayRestore(true);
            if (this.context !== previous) return SceKernelErrors.ERROR_KERNEL_WAIT_STATUS_RELEASED;
        }
        if (boot.installedTitle) {
            this.gameTitle = '';
            this.discId = undefined;
            if (format === 'elf') {
                this.loadIcon0(Stream.fromArray([]));
                this.loadPic1(Stream.fromArray([]));
            }
        }
        this.startRuntime(true);
        this.context.loadExecApiType = boot.apiType;
        if (boot.cwd) {
            this.fileManager.cwd = boot.cwd;
            this.fileManager.host0Directory = boot.cwd;
        }
        try {
            await this._loadAndExecuteAsync(stream, path, {guestArguments: args, fromBuffer: boot.fromBuffer, replacing: true});
            return 0;
        } catch (error) {
            console.error('sceKernelLoadExec:', error);
            this.threadManager.exitGame(-1);
            this.stop();
            return SceKernelErrors.ERROR_KERNEL_ILLEGAL_OBJECT_FORMAT;
        }
    }

	private gameTitle: string = '';
    private discId?: string;

	private processParamsPsf(data: Stream) {
		const psf = Psf.fromStream(data.clone());
		const entries = psf.entriesByName;
		this.gameTitle = entries['TITLE'];
        const discId = entries['DISC_ID'];
        if (!this.discId && typeof discId === 'string' && /^[A-Z]{4}-?\d{5}$/i.test(discId.trim())) {
            this.discId = discId.trim().replace('-', '').toUpperCase();
        }
        const text = (key: string) => typeof entries[key] === 'string' ? entries[key] as string : '';
        const number = (key: string) => typeof entries[key] === 'number' ? entries[key] as number : 0;
        this.context.gameParameters = {
            product: this.discId ?? text('DISC_ID'), parental: number('PARENTAL_LEVEL'), savedataId: text('SAVEDATA_ID'),
            appVersion: text('APP_VER'), bootable: number('BOOTABLE'), opnssmpVersion: number('OPNSSMP_VER'),
            firmwareVersion: text('PSP_SYSTEM_VER'),
        };
        this.moduleManager.getByName('InitForKernel').getInstance(InitForKernel)!.setBootParamSfo(data.toArrayBuffer());
		console.log(entries);
	}

    private async preparePersistedState(executable: ArrayBuffer) {
        if (!this.persistSaveStates) return;
        const hash = Stream.fromSize(20);
        sha1Hash.digest(Stream.fromArrayBuffer(executable), executable.byteLength, hash);
        const digest = Array.from(hash.toUInt8Array(), byte => byte.toString(16).padStart(2, '0')).join('');
        const id = this.context.gameId.toUpperCase().replace(/[^A-Z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'ELF';
        const game = id + '-' + digest;
        const bindings = new StateBindings(this.context, this.stateReferences());
        this.moduleManager.onModuleInitialized.add((name, module) => bindings.bindHleModule(name, module));
        this.persistentState = {game, directory: stateRoot + id + '/', bindings, available: new Map()};
        await this.refreshStateSlots();
    }

    async refreshStateSlots() {
        const persistent = this.persistentState;
        if (!persistent) return;
        // All backends see the same slot even when several older copies exist.
        // Prefer the common slot, then look for the old names without moving files.
        const games = [persistent.game, ...legacyStateBackends.map(backend => persistent.game + '-' + backend)];
        const paths = saveStateSlots.map(slot => games.flatMap(game => {
            const name = this.stateFile(game, slot);
            return [persistent.directory + name, stateRoot + name];
        }));
        const existing = await this.storageVfs.filterExistingPaths(paths.flat());
        if (persistent !== this.persistentState) return;
        persistent.available.clear();
        for (const [index, slot] of saveStateSlots.entries()) {
            const path = paths[index].find(name => existing.has(name));
            if (path) persistent.available.set(slot, path);
        }
    }

	public onPic0 = new Signal1<Uint8Array>();
	public onPic1 = new Signal1<Uint8Array>();
	
	private loadIcon0(data: Stream) {
		this.onPic0.dispatch(data.toUInt8Array());
	}
	
	private loadPic1(data: Stream) {
		this.onPic1.dispatch(data.toUInt8Array());
	}

    private async _loadAndExecuteAsync(asyncStream: AsyncStream, pathToFile: string, boot: ExecutableBootOptions = {}): Promise<any> {
        const fileFormat = await detectFormatAsync(asyncStream)
        console.info(`File:: size: ${asyncStream.size}, format: "${fileFormat}", name: "${asyncStream.name}", pathToFile: "${pathToFile}"`);
        switch (fileFormat) {
            case 'ciso': {
                const asyncStream2 = await Cso.fromStreamAsync(asyncStream)
                return await this._loadAndExecuteAsync(asyncStream2, pathToFile, {resumeState: boot.resumeState});
            }
            case 'pbp': {
                const executableArrayBuffer = await asyncStream.readChunkAsync(0, asyncStream.size)
                const pbp = Pbp.fromStream(Stream.fromArrayBuffer(executableArrayBuffer));
                this.processParamsPsf(pbp.get(PbpNames.ParamSfo));
                this.loadIcon0(pbp.get(PbpNames.Icon0Png));
                this.loadPic1(pbp.get(PbpNames.Pic1Png));
                return await this._loadAndExecuteAsync(new MemoryAsyncStream(pbp.get(PbpNames.PspData).toArrayBuffer()), pathToFile, boot);
            }
            case 'psp': {
                const executableArrayBuffer = await asyncStream.readChunkAsync(0, asyncStream.size)
                const {executable, moduleAttributes} = await unwrapPspExecutable(Stream.fromArrayBuffer(executableArrayBuffer));
                const stream = new MemoryAsyncStream(executable.toArrayBuffer(), pathToFile + ".CryptedPSP");
                return await this._loadAndExecuteAsync(stream, pathToFile, {...boot, wrappedModuleAttributes: moduleAttributes});
            }
            case 'zip': {
                const zip = await Zip.fromStreamAsync(asyncStream)
                const zipFs = new ZipVfs(zip, this.storageVfs);
                const mountableVfs = this.ms0Vfs;
                mountableVfs.mountVfs('/PSP/GAME/virtual', zipFs);
                const availableElf = ['/EBOOT.ELF', '/BOOT.ELF', '/EBOOT.PBP'].first(item => zip.has(item))!;
                console.log(`elf: ${availableElf}`);
                const node = await zipFs.openAsync(availableElf, FileOpenFlags.Read, parseInt('0777', 8))
                const data = await node.readAllAsync()
                return await this._loadAndExecuteAsync(MemoryAsyncStream.fromArrayBuffer(data), 'ms0:/PSP/GAME/virtual/EBOOT.ELF', {resumeState: boot.resumeState});
            }
            case 'chd':
            case 'iso': {
                const image = fileFormat === 'chd' ? await Chd.fromStreamAsync(asyncStream) : asyncStream;
                const iso = await Iso.fromStreamAsync(image);
                const isoFs = this.mountDisc(iso);

                const exists = await isoFs.existsAsync('PSP_GAME/PARAM.SFO');

                if (!exists) {
                    const mountableVfs = this.ms0Vfs;
                    mountableVfs.mountVfs('/PSP/GAME/virtual', new ProxyVfs([isoFs, this.storageVfs]));

                    const bootBinData = await isoFs.readAllAsync('EBOOT.PBP')
                    return await this._loadAndExecuteAsync(MemoryAsyncStream.fromArrayBuffer(bootBinData), 'ms0:/PSP/GAME/virtual/EBOOT.PBP', {resumeState: boot.resumeState})
                } else {
                    const paramSfoData = await isoFs.readAllAsync('PSP_GAME/PARAM.SFO')
                    this.processParamsPsf(Stream.fromArrayBuffer(paramSfoData));

                    for (const [path, signal] of [
                        ['PSP_GAME/ICON0.PNG', this.onPic0],
                        ['PSP_GAME/PIC1.PNG', this.onPic1],
                    ] as const) {
                        const file = iso.childrenByPath[path];
                        if (!signal.length || !file || file.isDirectory || !file.size) continue;
                        try {
                            // Worker listeners can transfer the buffer, so keep the disc data independent.
                            signal.dispatch(Stream.fromArrayBuffer(await file.readChunkAsync(0, file.size)).toUInt8Array());
                        } catch (e) {
                            console.warn('Could not load optional disc image', path, e);
                        }
                    }

                    // Some discs store a zero-filled placeholder in BOOT.BIN.
                    const bootPath = 'PSP_GAME/SYSDIR/BOOT.BIN';
                    const bootFile = iso.childrenByPath[bootPath];
                    const header = bootFile && !bootFile.isDirectory && bootFile.size >= 4
                        ? Stream.fromArrayBuffer(await bootFile.readChunkAsync(0, 4)) : undefined;
                    const path = header && detectPspExecutableFormat(header) ? bootPath : 'PSP_GAME/SYSDIR/EBOOT.BIN';
                    const bootBinData = await isoFs.readAllAsync(path)
                    return await this._loadAndExecuteAsync(MemoryAsyncStream.fromArrayBuffer(bootBinData), `disc0:/${path}`, {resumeState: boot.resumeState});
                }
            }
            case 'elf': {
                const executableArrayBuffer = await asyncStream.readChunkAsync(0, asyncStream.size)
                const {guestArguments, replacing, wrappedModuleAttributes} = boot;
                const init = this.moduleManager.getByName('InitForKernel').getInstance(InitForKernel)!;
                init.initializeBootChunks();

                if (typeof document != 'undefined') {
                    document.title = this.gameTitle ? `${this.gameTitle} - JSPspEmu` : 'JSPspEmu';
                }

                const mountableVfs = this.ms0Vfs
                mountableVfs.mountFileData('/PSP/GAME/virtual/EBOOT.ELF', executableArrayBuffer)
                const elfStream = Stream.fromArrayBuffer(executableArrayBuffer)

                if (!replacing) this.fileManager.cwd = new Uri(pathToFile.startsWith('disc0:') ? discGameDirectory : virtualGameDirectory);
                const argument = guestArguments ?? new TextEncoder().encode(pathToFile + '\0');
                const argumentsPartition = this.memoryManager.userPartition.allocateLow(Math.max(0x4000, argument.length));
                this.memory.getPointerU8Array(argumentsPartition.low, argument.length).set(argument);

                const pspElf = new PspElfLoader(this.memory, this.memoryManager, this.moduleManager, this.syscallManager)
                pspElf.load(elfStream)
                pspElf.setState(PspModuleState.Started);
                this.context.symbolLookup = pspElf
                this.context.gameTitle = this.gameTitle
                this.context.gameId = this.discId ?? pspElf.moduleInfo.name;
                this.context.executablePath = pathToFile;
                const moduleInfo = pspElf.moduleInfo

                //this.memory.dump(); debugger;

                // "ms0:/PSP/GAME/virtual/EBOOT.PBP"
                const kernel = (moduleInfo.moduleAtributes & ElfPspModuleInfoAtributesEnum.KernelMode) !== 0;
                // A Game Sharing wrapper can declare USB/WLAN even when the embedded ELF says user mode.
                const moduleLevel = (wrappedModuleAttributes ?? moduleInfo.moduleAtributes) & ElfPspModuleInfoAtributesEnum.PrivilegeMask;
                const wirelessBoot = this.context.loadExecApiType === LoadExecApiType.UsbWlan && moduleLevel === ElfPspModuleInfoAtributesEnum.UsbWlan;
                const attributes = kernel ? PspThreadAttributes.Kernel : wirelessBoot ? PspThreadAttributes.UsbWlan : 0;
                const startupStackSize = pspElf.getLifecycleThreadParameters(true)?.stackSize || (kernel ? 0x1000 : 0x40000);
                const thread = this.threadManager.create('main', moduleInfo.pc, 10, MathUtils.nextAligned(startupStackSize, 0x100),
                    attributes, kernel ? this.memoryManager.kernelPartition : this.memoryManager.stackPartition);
                thread.id = this.threadManager.threadUids.allocate(thread);
                if (kernel) {
                    thread.state.setGPR(4, argument.length);
                    thread.state.setGPR(5, argument.length ? argumentsPartition.low : 0);
                } else {
                    const result = thread.prepareStart(argument.length, argumentsPartition.low);
                    if (result !== 0) {
                        thread.delete();
                        this.threadManager.threadUids.remove(thread.id);
                        throw new Error(`Cannot start the PSP module (${result >>> 0})`);
                    }
                }
                if (!boot.fromBuffer) init.setBootFileName(pathToFile);
                thread.onExit = Emulator.finishStartup({thread, init});
                thread.state.GP = moduleInfo.gp
                // LoadExec builds a fresh runtime. Its callbacks and slots belong
                // to the new executable even when it shares the launcher's disc ID.
                const context = this.context;
                const registry = this.moduleManager.getByName('sceReg').getInstance(sceReg)!;
                await Promise.all([this.preparePersistedState(executableArrayBuffer), registry.loadPersisted()]);
                if (context !== this.context || !this.threadManager.running) return;
                // While IndexedDB was pending the scheduler could observe zero
                // runnable threads. Only enable automatic exit at thread start.
                this.threadManager.exitWhenThreadsFinish = !!replacing;
                if (!replacing) this.launchStateGame = this.persistentState?.game;
                // The restored scheduler already contains the running guest threads.
                if (boot.resumeState) await this.restoreState(undefined, boot.resumeState);
                else {
                    const game = this.persistentState?.game;
                    if (game && this.cpuConfig.backend === 'wasm' && this.cpuConfig.compileWasmRegions) {
                        this.wasmResume?.abort();
                        const warmup = this.wasmResume = new AbortController();
                        prepareWasmBootProfile(game, this.threadManager.instructionCache, this.display, warmup.signal);
                    }
                    thread.start();
                }
                if (replacing) this.onStateSlotsChanged?.();
                return;
            }
            default:
                throw new Error(`"Unhandled format '${fileFormat}'`)
        }
    }

	async loadExecuteAndWaitAsync(asyncStream: AsyncStream, url: string, afterStartCallback: () => void) {
		this.gameTitle = '';
        await this.loadAndExecuteAsync(asyncStream, url)
        try {
            if (afterStartCallback) afterStartCallback();

            //console.error('WAITING!');
            await this.threadManager.waitExitGameAsync()
            this.stop()
            return this.emulatorVfs.output;
        } catch (e) {
            console.error(e);
            if (e instanceof Error && e.stack) console.error(e.stack);
            throw(e);
        }
	}

	static disableLog() {
		loggerPolicies.disableAll = true;
	}
	
	onDrawBatches = new Signal2<OptimizedDrawBuffer, OptimizedBatch[]>();

    mountDisc(iso: Iso, namedUmdUnits: 'bytes' | 'sectors' = 'sectors') {
        const previous = this.context.umdMedia;
        const lidChanged = !previous?.inserted;
        if (previous) previous.inserted = false;
        const disc = this.context.umdMedia = {inserted: true};
        const files = new IsoVfs(iso, false, namedUmdUnits, disc);
        const media = new IsoVfs(iso, true, namedUmdUnits, disc);
        this.fileManager.mount('disc0', files).mount('disc1', files);
        this.fileManager.mount('umd0', media).mount('umd1', media);
        this.notifyUmdMedia(true, lidChanged);
        return files;
    }

    ejectDisc() {
        const disc = this.context.umdMedia;
        if (!disc?.inserted) return false;
        disc.inserted = false;
        this.notifyUmdMedia(false, true);
        return true;
    }

    private notifyUmdMedia(inserted: boolean, lidChanged: boolean) {
        const modules = this.moduleManager.initializedModules;
        if (lidChanged && modules.includes('sceSyscon_driver')) {
            this.moduleManager.getByName('sceSyscon_driver').getInstance(sceSyscon_driver)!.umdSwitchChanged(inserted);
        }
        if (modules.includes('sceUmdUser')) {
            this.moduleManager.getByName('sceUmdUser').getInstance(sceUmdUser)!.mediaChanged(inserted);
        }
    }

	async loadAndExecuteAsync(asyncStream: AsyncStream, url: string, readDirectory?: UriDirectoryReader,
	    guestPath = 'ms0:/PSP/GAME/virtual/EBOOT.PBP', sharedGame?: SharedGameLaunch, resumeState?: ArrayBuffer) {
		if (typeof document != 'undefined') DomHelp.fromId('game_menu').hide();
		url = String(url);

		this.gameTitle = '';
		this.discId = undefined;
		this.loadIcon0(Stream.fromArray([]));
		this.loadPic1(Stream.fromArray([]));
		try {
            const mainRamSize = this.automaticRam
                ? (await requiresExtendedRam(asyncStream) ? Memory.EXTENDED_RAM_SIZE : Memory.STANDARD_RAM_SIZE)
                : this.memory.mainRamSize;
            this.startRuntime(false, mainRamSize);
            if (sharedGame) {
                this.context.loadExecApiType = LoadExecApiType.UsbWlan;
                this.netManager.gameSharingRoom = sharedGame.room;
            }
            const parentUrl = url.replace(/\/[^//]+$/, '');
            console.info(`parentUrl: ${parentUrl}`);
            this.ms0Vfs.mountVfs('/PSP/GAME/virtual', new UriVfs(parentUrl, true, readDirectory));
            const host = sharedGame?.host;
            const guestArguments = host && new TextEncoder().encode(`${guestPath}\0${mac2string(host.mac)}\0${host.name}\0`);
            return await this._loadAndExecuteAsync(asyncStream, guestPath, {guestArguments, fromBuffer: sharedGame !== undefined, resumeState});
        } catch (e) {
			console.error(e);
			if (e instanceof Error && e.stack) console.error(e.stack);
			throw (e);
		}
	}

	async downloadAndExecuteAsync(url: string, resumeState?: ArrayBuffer) {
	    const stream = await UrlAsyncStream.fromUrlAsync(url)
        await this.loadAndExecuteAsync(stream, url, undefined, undefined, undefined, resumeState);
	}

    async downloadAndExecuteAndWaitAsync(url: string, afterStartCallback: () => void) {
	    const stream = await UrlAsyncStream.fromUrlAsync(url)
        return await this.loadExecuteAndWaitAsync(stream, url, afterStartCallback);
    }

	async executeFileAsync(file: File, sharedGame?: SharedGameLaunch, resumeState?: ArrayBuffer) {
        await this.loadAndExecuteAsync(new BufferedAsyncStream(new FileAsyncStream(file)), '.', undefined, undefined, sharedGame, resumeState);
	}
}
