import { WebGlPspDrawDriver } from '../core/gpu/webgl/webgl_driver';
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
    private emulator = new Emulator();
    private touch: Html5Touch;
    private debugOverlay: DebugOverlay;

    constructor(canvas: HTMLCanvasElement, webglCanvas: HTMLCanvasElement, touchControls: HTMLElement, debugTools: HTMLElement) {
        const emulator = this.emulator;
        const driver = new WebGlPspDrawDriver(webglCanvas, emulator.gpuStats);
        const audio = new Html5Audio2();
        let frameContext: Emulator['context'] | undefined;
        let showingWebGl = false;
        const showDisplay = (webGl: boolean) => {
            showingWebGl = webGl;
            emulator.display.setEnabledDisplay(!webGl);
        };
        this.touch = new Html5Touch(touchControls);
        this.debugOverlay = new DebugOverlay(debugTools, driver, frozen => {
            if (emulator.gpu) {
                emulator.gpu.freezing.value = frozen;
                if (frozen && frameContext === emulator.context) showDisplay(true);
            }
        }, () => emulator.gpu.dumpCommands());

        (self as typeof self & { emulator: Emulator }).emulator = emulator;
        emulator.canvas = canvas;
        emulator.webgl_canvas = webglCanvas;
        emulator.showSystemMessage = (message, yesNo) => {
            if (yesNo) return window.confirm(message);
            window.alert(message);
            return true;
        };
        emulator.config.language = Config.detectLanguage();
        driver.register(emulator.memory);
        emulator.captureDisplayFrame = () => frameContext === emulator.context ? driver.captureFrame() : undefined;
        emulator.restoreDisplayFrame = frame => driver.restoreFrame(frame);
        emulator.onPic0.add(data => Html5Icons.setPic0(data));
        emulator.onDrawBatches.add((drawBufferData, batches) => {
            const transfer = OptimizedDrawBufferTransfer.buildBatchesTransfer(drawBufferData, batches);
            driver.invalidatedMemoryAll();
            driver.drawBatchesTransfer(transfer);
            const display = emulator.display;
            const drawsToDisplay = driver.drawsToDisplay(display.getFrameBuffer(false));
            if (frameContext !== emulator.context) {
                frameContext = emulator.context;
                showDisplay(drawsToDisplay);
                display.setHostVblankCallback(() => {
                    if (!emulator.gpu.freezing.value) showDisplay(driver.drawsToDisplay(display.getFrameBuffer(false)));
                });
            }
            if (showingWebGl && !drawsToDisplay && !emulator.gpu.freezing.value) {
                // Later draws can replace the WebGL canvas with an offscreen render target.
                showDisplay(false);
                display.update();
            }
            emulator.gpu.sync();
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
    saveState() { return this.emulator.saveState(); }
    loadState() { return this.emulator.loadState(); }
}
