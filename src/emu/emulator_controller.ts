import { WebGpuPspDrawDriver } from '../core/gpu/webgpu/driver';
import type {CameraInput, CameraRequest} from '../core/camera';
import type {MicrophoneInput} from '../core/microphone';
import type {GpsInput} from '../core/gps';
import type {PresentationRenderSize, PresentationSettings} from '../core/gpu/webgpu/presentation';
import { CpuBackend } from '../core/cpu/cpu_core';
import type {GuestBreakpointHit} from '../core/cpu/guest_debugger';
import type { DisplayFrameBuffer } from '../core/display';
import type {PspCtrlButtons} from '../core/controller';
import { CpuCompilationStats } from '../core/cpu/cpu_wasm';
import { OptimizedDrawBufferTransfer } from '../core/gpu/gpu_vertex';
import { ArrayBufferUtils, Microtask } from '../global/utils';
import { ButtonPreference, type PspLanguages } from '../hle/structs';
import type {SharedGameLaunch} from './game_sharing';
import { Html5Audio2 } from '../html5/Html5Audio';
import { Html5Battery } from '../html5/Html5Battery';
import { Html5Icons } from '../html5/Html5Icons';
import { Html5Touch } from '../html5/Html5Touch';
import { Emulator } from './emulator';
import type {SaveMirror} from '../hle/vfs/vfs_storage';
import type { SystemMessageOptions } from './context';
import { DebugOverlay } from './emulator_overlay';
import { WorkerPspDrawDriver } from './gpu_worker_driver';
import { EmulatorUI, SystemDialogs } from '../ui/emulator_ui';

export class EmulatorController {
    private shaderProfileActive = false;
    set onGuestBreakpoint(listener: (hit: GuestBreakpointHit) => void) { this.emulator.onGuestBreakpoint = listener; }
    debugBreakpoints(addresses?: number[]) { return this.emulator.debugBreakpoints(addresses); }
    stepGuestInstruction() { this.emulator.stepGuestInstruction(); }
    setPresentation(settings: PresentationSettings, size?: PresentationRenderSize) { this.driver.setPresentation(settings, size); }
    set onStateSlotsChanged(callback: () => void) { this.emulator.onStateSlotsChanged = callback; }

    static async create(canvas: HTMLCanvasElement, webgpuCanvas: HTMLCanvasElement, touchControls: HTMLElement,
                        debugTools: HTMLElement, systemDialog: HTMLDialogElement, worker: boolean) {
        const emulator = new Emulator();
        const driver = worker ? await WorkerPspDrawDriver.create(webgpuCanvas, emulator.gpuStats, emulator.memory) :
            await WebGpuPspDrawDriver.create(webgpuCanvas, emulator.gpuStats, emulator.memory);
        const controller = new EmulatorController(emulator, driver, canvas, webgpuCanvas, touchControls, debugTools);
        const dialogs = controller.dialogs = new SystemDialogs(systemDialog, active => {
            controller.dialogOpen = active;
            emulator.controller?.setHostInputBlocked(active || controller.menuOpen);
        });
        const showMessage = (message: string, options?: SystemMessageOptions) => dialogs.show(message, {
            language: emulator.config.language,
            swapButtons: emulator.config.buttonPreference === ButtonPreference.JAP,
            ...options,
        });
        emulator.showSystemMessage = showMessage;
        emulator.dismissSystemMessages = () => dialogs.dismissAll();
        EmulatorUI.showError = showMessage;
        return controller;
    }

    private touch: Html5Touch;
    private dialogs!: SystemDialogs;
    private menuOpen = false;
    private dialogOpen = false;
    private readonly audio = new Html5Audio2();
    private debugOverlay: DebugOverlay;
    private canvasFrames = 0;
    onStandby?: () => void;

    private constructor(private emulator: Emulator, private driver: WebGpuPspDrawDriver | WorkerPspDrawDriver,
                        canvas: HTMLCanvasElement, webgpuCanvas: HTMLCanvasElement, touchControls: HTMLElement, debugTools: HTMLElement) {
        const {audio} = this;
        let frameContext: Emulator['context'] | undefined;
        let workerContext: Emulator['context'] | undefined;
        let showingWebGpu = false;
        const showDisplay = (webGpu: boolean) => {
            showingWebGpu = webGpu;
            emulator.display.setEnabledDisplay(!webGpu);
        };
        this.touch = new Html5Touch(touchControls);
        this.debugOverlay = new DebugOverlay(debugTools, driver, emulator.cpuConfig, frozen => {
            if (emulator.gpu) {
                emulator.gpu.freezing.value = frozen;
                if (frozen && frameContext === emulator.context) {
                    driver.redrawLastTransfer();
                    showDisplay(true);
                }
            }
        }, () => emulator.gpu.dumpCommands(), undefined, enabled => emulator.memory.setDataCacheEnabled(enabled));

        (self as typeof self & { emulator: Emulator }).emulator = emulator;
        emulator.canvas = canvas;
        emulator.webgpu_canvas = webgpuCanvas;
        emulator.onRuntimeStarted = () => {
            if (!emulator.controller.getContributors().includes(this.touch)) emulator.controller.addContributor(this.touch);
            emulator.display.setHostCanvasFrameCallback(() => this.canvasFrames++);
        };
        emulator.onStandby = () => {
            this.debugOverlay.setGameActive(false);
            this.onStandby?.();
        };
        emulator.captureDisplayFrame = () => frameContext === emulator.context ? driver.captureFrame() : undefined;
        emulator.restoreDisplayFrame = frame => { if (frame) driver.restoreFrame(frame); };
        emulator.onPic0.add(data => Html5Icons.setPic0(data));
        emulator.onDrawBatches.add(async (drawBufferData, batches) => {
            const gpu = emulator.gpu;
            const display = emulator.display;
            const shown = (frame: DisplayFrameBuffer, webGpu: boolean) => {
                if (gpu !== emulator.gpu || gpu.freezing.value) return;
                const latest = display.getFrameBuffer(false);
                if (latest.address !== frame.address || latest.pixelFormat !== frame.pixelFormat || latest.bufferWidth !== frame.bufferWidth) return;
                const wasShowingWebGpu = showingWebGpu;
                showDisplay(webGpu);
                if (wasShowingWebGpu && !showingWebGpu) display.update();
            };
            const present = () => {
                const frame = display.getFrameBuffer(false);
                const presentation = driver.presentDisplay(frame);
                if (typeof presentation === 'boolean') shown(frame, presentation);
                else void presentation.then(result => shown(frame, result), () => shown(frame, false));
            };
            const finish = () => {
                if (gpu !== emulator.gpu) return;
                const firstFrame = frameContext !== emulator.context;
                if (firstFrame) {
                    frameContext = emulator.context;
                    display.setHostVblankCallback(() => { if (!gpu.freezing.value) present(); });
                }
                if (!gpu.freezing.value && (firstFrame || driver instanceof WebGpuPspDrawDriver)) present();
                gpu.sync();
            };
            try {
                if (driver instanceof WorkerPspDrawDriver) {
                    gpu.setRenderPoller(driver.poll);
                    const frame = display.getFrameBuffer(false);
                    const transfer = OptimizedDrawBufferTransfer.buildBatchesTransfer(drawBufferData, batches);
                    const active = () => gpu === emulator.gpu;
                    if (workerContext && workerContext !== emulator.context) {
                        await driver.reset();
                        if (!active()) return;
                    }
                    workerContext = emulator.context;
                    await driver.drawBatchesTransfer(transfer, frame, active, result => {
                        shown(frame, result);
                        finish();
                    });
                } else {
                    if (frameContext === emulator.context && !gpu.freezing.value) present();
                    drawBufferData.setRenderer(driver);
                    await driver.drawBatchesTransfer(OptimizedDrawBufferTransfer.buildBatchesTransfer(drawBufferData, batches, true));
                    finish();
                }
            } catch (error) {
                console.error('GE rendering failed', error);
                this.stop();
                void emulator.showSystemMessage?.(String(error));
            }
        });
        emulator.audio.onPlayDataAsync.add((id: number, channels: number, data: Int16Array, left: number, right: number) => {
            return audio.playDataAsync(id, channels, ArrayBufferUtils.cloneInt16Array(data), left, right,
                emulator.audio.getChannelFrequency(id), emulator.audio.isClockedChannel(id), emulator.context.threadManager.clock.microseconds / 1000);
        });
        emulator.audio.onStart.add(id => audio.startChannel(id));
        emulator.audio.onStop.add(id => audio.stopChannel(id));
        Html5Battery.registerAndSetCallback(info => emulator.setBatteryInfo(info));
        Microtask.execute();
    }

    async load(source: string | File, backend: CpuBackend, saves?: SaveMirror, sharedGame?: SharedGameLaunch,
               resumeState?: ArrayBuffer, profileShaders = false) {
        this.stop();
        this.emulator.saveMirror = saves;
        this.canvasFrames = 0;
        await this.driver.reset();
        if (profileShaders) await this.startShaderProfile();
        this.emulator.cpuConfig.backend = backend;
        this.emulator.cpuConfig.compilation = new CpuCompilationStats();
        if (typeof source === 'string') {
            await this.emulator.downloadAndExecuteAsync(source, resumeState);
        } else {
            await this.emulator.executeFileAsync(source, sharedGame, resumeState);
        }
        this.debugOverlay.setGameActive(true);
        return this.emulator.context.gameTitle;
    }

    set onCameraRequest(callback: (request?: CameraRequest) => void) { this.emulator.camera.onRequest = callback; }
    sendCamera(input: CameraInput) { this.emulator.camera.receive(input); }
    set onMicrophoneRequest(callback: (token?: number) => void) { this.emulator.microphone.onRequest = callback; }
    sendMicrophone(input: MicrophoneInput) { this.emulator.microphone.receive(input); }
    set onGpsRequest(callback: (token?: number) => void) { this.emulator.gps.onRequest = callback; }
    sendGps(input: GpsInput) { this.emulator.gps.receive(input); }

    stop() {
        if (this.shaderProfileActive) void this.stopShaderProfile().catch(() => {});
        this.debugOverlay.setGameActive(false);
        this.emulator.stop();
        this.setPaused(false);
    }

    showDeveloperTools(visible: boolean) {
        this.debugOverlay.setVisible(visible);
    }

    clearTouchControls() {
        this.touch.clear();
    }
    setDebugButtons(buttons: PspCtrlButtons) { this.touch.debugButtons = buttons; }

    setLanguage(language: PspLanguages) { this.emulator.config.language = language; }
    setNickname(nickname: string) { this.emulator.setNickname(nickname); }
    setFastForward(enabled: boolean) { this.emulator.setFastForward(enabled); }
    setPaused(paused: boolean) {
        this.emulator.setPaused(paused);
        this.audio.setPaused(paused);
    }
    pressPowerSwitch() { this.emulator.pressPowerSwitch(); }

    setMenuOpen(open: boolean) {
        this.menuOpen = open;
        this.emulator.controller?.setHostInputBlocked(open || this.dialogOpen);
    }

    focusSystemDialog() { return this.dialogs.focus(); }

    get hasSavedState() { return this.emulator.hasSavedState; }
    hasStateInSlot(slot: number) { return this.emulator.hasStateInSlot(slot); }
    refreshStateSlots() { return this.emulator.refreshStateSlots(); }
    get presentedFrames() { return this.driver.stats.presentedFrames + this.canvasFrames; }
    get generatedFrames() { return this.driver.stats.generatedFrames; }
    get displayActivity() { return this.emulator.display?.hostDisplayActivity; }
    getGpuStats() {
        const {onStats: _signal, ...counters} = this.driver.stats;
        return counters;
    }
    async startShaderProfile() {
        await this.driver.startShaderProfile();
        this.shaderProfileActive = true;
    }

    async stopShaderProfile() {
        this.shaderProfileActive = false;
        return this.driver.stopShaderProfile();
    }
    captureRestartState() { return this.emulator.captureRestartState(); }
    captureSnapshot() { return this.emulator.captureSnapshot(); }
    restoreSnapshot(data: ArrayBuffer) { return this.emulator.restoreSnapshot(data); }
    saveState(slot = 1) { return this.emulator.saveState(slot); }
    loadState(slot = 1) { return this.emulator.loadState(slot); }
}
