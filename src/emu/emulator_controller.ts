import { WebGpuPspDrawDriver } from '../core/gpu/webgpu/driver';
import { CpuBackend } from '../core/cpu/cpu_core';
import { CpuCompilationStats } from '../core/cpu/cpu_wasm';
import { OptimizedDrawBufferTransfer } from '../core/gpu/gpu_vertex';
import { ArrayBufferUtils, Microtask } from '../global/utils';
import { Config } from '../hle/config';
import { Html5Audio2 } from '../html5/Html5Audio';
import { Html5Battery } from '../html5/Html5Battery';
import { Html5Icons } from '../html5/Html5Icons';
import { Html5Touch } from '../html5/Html5Touch';
import { Emulator } from './emulator';
import { DebugOverlay } from './emulator_overlay';

export class EmulatorController {
    static async create(canvas: HTMLCanvasElement, webgpuCanvas: HTMLCanvasElement, touchControls: HTMLElement, debugTools: HTMLElement) {
        const emulator = new Emulator();
        const driver = await WebGpuPspDrawDriver.create(webgpuCanvas, emulator.gpuStats, emulator.memory);
        return new EmulatorController(emulator, driver, canvas, webgpuCanvas, touchControls, debugTools);
    }

    private touch: Html5Touch;
    private debugOverlay: DebugOverlay;

    private constructor(private emulator: Emulator, private driver: WebGpuPspDrawDriver, canvas: HTMLCanvasElement, webgpuCanvas: HTMLCanvasElement, touchControls: HTMLElement, debugTools: HTMLElement) {
        const audio = new Html5Audio2();
        let frameContext: Emulator['context'] | undefined;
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
        }, () => emulator.gpu.dumpCommands());

        (self as typeof self & { emulator: Emulator }).emulator = emulator;
        emulator.canvas = canvas;
        emulator.webgpu_canvas = webgpuCanvas;
        emulator.showSystemMessage = (message, yesNo) => {
            if (yesNo) return window.confirm(message);
            window.alert(message);
            return true;
        };
        emulator.config.language = Config.detectLanguage();
        emulator.captureDisplayFrame = () => frameContext === emulator.context ? driver.captureFrame() : undefined;
        emulator.restoreDisplayFrame = frame => driver.restoreFrame(frame);
        emulator.onPic0.add(data => Html5Icons.setPic0(data));
        emulator.onDrawBatches.add(async (drawBufferData, batches) => {
            const gpu = emulator.gpu;
            const display = emulator.display;
            if (frameContext === emulator.context && !gpu.freezing.value) {
                showDisplay(driver.presentDisplay(display.getFrameBuffer(false)));
            }
            try {
                drawBufferData.setTextureCapture(driver.captureTexture);
                const transfer = OptimizedDrawBufferTransfer.buildBatchesTransfer(drawBufferData, batches, true);
                await driver.drawBatchesTransfer(transfer);
            } catch (error) {
                console.error('GE rendering failed', error);
                this.stop();
                emulator.showSystemMessage?.(String(error), false);
                return;
            }
            if (gpu !== emulator.gpu) return;
            if (frameContext !== emulator.context) {
                frameContext = emulator.context;
                display.setHostVblankCallback(() => {
                    if (!gpu.freezing.value) showDisplay(driver.presentDisplay(display.getFrameBuffer(false)));
                });
            }
            if (!gpu.freezing.value) {
                const wasShowingWebGpu = showingWebGpu;
                showDisplay(driver.presentDisplay(display.getFrameBuffer(false)));
                if (wasShowingWebGpu && !showingWebGpu) display.update();
            }
            gpu.sync();
        });
        emulator.audio.onPlayDataAsync.add((id: number, channels: number, data: Int16Array, left: number, right: number) => {
            return audio.playDataAsync(id, channels, ArrayBufferUtils.cloneInt16Array(data), left, right,
                emulator.audio.getChannelFrequency(id), emulator.audio.isClockedChannel(id));
        });
        emulator.audio.onStart.add(id => audio.startChannel(id));
        emulator.audio.onStop.add(id => audio.stopChannel(id));
        Html5Battery.registerAndSetCallback(info => {
            emulator.battery.charging = info.charging;
            emulator.battery.level = info.level;
            emulator.battery.lifetime = info.lifetime;
        });
        Microtask.execute();
    }

    async load(source: string | File, backend: CpuBackend) {
        this.stop();
        await this.driver.reset();
        this.emulator.cpuConfig.backend = backend;
        this.emulator.cpuConfig.compilation = new CpuCompilationStats();
        if (typeof source === 'string') {
            await this.emulator.downloadAndExecuteAsync(source);
        } else {
            await this.emulator.executeFileAsync(source);
        }
        this.emulator.controller.addContributor(this.touch);
        this.debugOverlay.setGameActive(true);
        return this.emulator.context.gameTitle;
    }

    stop() {
        this.debugOverlay.setGameActive(false);
        this.emulator.stop();
    }

    showDeveloperTools(visible: boolean) {
        this.debugOverlay.setVisible(visible);
    }

    clearTouchControls() {
        this.touch.clear();
    }

    get hasSavedState() { return this.emulator.hasSavedState; }
    hasStateInSlot(slot: number) { return this.emulator.hasStateInSlot(slot); }
    get presentedFrames() { return this.driver.stats.presentedFrames; }
    saveState(slot = 1) { return this.emulator.saveState(slot); }
    loadState(slot = 1) { return this.emulator.loadState(slot); }
}
