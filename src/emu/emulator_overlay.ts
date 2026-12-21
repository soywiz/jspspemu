import { WebGpuPspDrawDriver } from '../core/gpu/webgpu/driver';
import type { WorkerPspDrawDriver } from './gpu_worker_driver';
import type { CpuConfig } from '../core/cpu/cpu_core';
import { GpuStats } from '../core/gpu/gpu_stats';
import { numberToFileSize, numberToSeparator } from '../global/utils';

type CounterKey = Exclude<keyof GpuStats, 'onStats' | 'updateAndReset'>;
export type DebugRenderer = Pick<WebGpuPspDrawDriver | WorkerPspDrawDriver, 'stats' | 'onDraw' | 'drawRatio' |
    'getFramebufferSize' | 'setFramebufferSize' | 'redrawLastTransfer' | 'supportsLazyReadback' |
    'enableColors' | 'antialiasing' | 'enableTextures' | 'enableSkinning' | 'enableBilinear' | 'preciseBlending' |
    'textureScaling' | 'fastBlend16Bit' | 'enableLazyReadback'>;

const counters: [CounterKey, string][] = [
    ['timePerFrame', 'Frame time'],
    ['batchCount', 'Batches'],
    ['totalCommands', 'GPU commands'],
    ['totalStalls', 'GPU stalls'],
    ['vertexCount', 'Vertices'],
    ['indexCount', 'Indexed draws'],
    ['nonIndexCount', 'Non-indexed draws'],
    ['primCount', 'Primitives'],
    ['trianglePrimCount', 'Triangles'],
    ['triangleStripPrimCountalue', 'Triangle strips'],
    ['spritePrimCount', 'Sprites'],
    ['otherPrimCount', 'Other primitives'],
    ['textureChecks', 'Texture checks'],
    ['textureBytesChecked', 'Texture data checked'],
];

const webgpuCounters: [CounterKey, string][] = [
    ['webgpuBufferCount', 'WebGPU buffers'],
    ['webgpuUploadBytes', 'WebGPU upload / submission'],
];

export class DebugOverlay {
    private metrics = document.createElement('dl');
    private actions = document.createElement('div');
    private values = new Map<CounterKey, HTMLElement>();
    private freezeButton: HTMLButtonElement;
    private dumpButton: HTMLButtonElement;
    private visible = false;

    constructor(
        root: HTMLElement,
        private driver: DebugRenderer,
        cpuConfig: CpuConfig,
        private freezeGpu: (freeze: boolean) => void,
        dumpCommands: () => void,
        setPrecision?: (precision: CpuConfig['vfpuPrecision']) => void,
        setDataCache?: (enabled: boolean) => void,
    ) {
        this.metrics.className = 'debug-metrics';
        this.actions.className = 'debug-actions';
        root.append(this.metrics, this.actions);

        for (const [key, name] of [...webgpuCounters, ...counters]) {
            const item = document.createElement('div');
            const label = document.createElement('dt');
            const value = document.createElement('dd');
            label.textContent = name;
            item.append(label, value);
            this.metrics.append(item);
            this.values.set(key, value);
        }
        this.renderStats(driver.stats, webgpuCounters);
        driver.stats.onStats.add(stats => {
            if (this.visible) this.renderStats(stats);
        });
        driver.onDraw.add(() => {
            if (this.visible) this.renderStats(driver.stats, webgpuCounters);
        });

        const batchSlider = document.createElement('input');
        batchSlider.type = 'range';
        batchSlider.max = '1000';
        batchSlider.value = '1000';
        batchSlider.addEventListener('input', () => {
            driver.drawRatio = batchSlider.valueAsNumber / 1000;
            driver.redrawLastTransfer();
        });
        this.addField('Draw batches', batchSlider);

        const resolution = document.createElement('select');
        resolution.id = 'render-scale';
        for (const scale of [1, 2, 3, 4]) resolution.add(new Option(`${scale}×`, String(scale)));
        const preferred = Number(localStorage.getItem('jspspemu.renderScale'));
        if ([1, 2, 3, 4].includes(preferred)) driver.setFramebufferSize(480 * preferred, 272 * preferred);
        resolution.value = String(driver.getFramebufferSize().width / 480);
        resolution.addEventListener('change', () => {
            const scale = Number(resolution.value);
            localStorage.setItem('jspspemu.renderScale', resolution.value);
            driver.setFramebufferSize(480 * scale, 272 * scale);
            driver.redrawLastTransfer();
        });
        this.addField('Render scale', resolution);

        const vfpu = document.createElement('select');
        vfpu.add(new Option('Accurate', 'accurate'));
        vfpu.add(new Option('Fast', 'fast'));
        vfpu.title = 'Fast uses native arithmetic and can skip scalar FPU exception flags. Accurate tracks flags and PSP vector rounding.';
        cpuConfig.vfpuPrecision = localStorage.getItem('jspspemu.vfpuPrecision') === 'accurate' ? 'accurate' : 'fast';
        vfpu.value = cpuConfig.vfpuPrecision;
        vfpu.addEventListener('change', () => {
            cpuConfig.vfpuPrecision = vfpu.value === 'fast' ? 'fast' : 'accurate';
            localStorage.setItem('jspspemu.vfpuPrecision', cpuConfig.vfpuPrecision);
            setPrecision?.(cpuConfig.vfpuPrecision);
        });
        this.addField('FPU / VFPU precision', vfpu);

        const ram = document.createElement('select');
        ram.add(new Option('Fast', 'fast'));
        ram.add(new Option('Accurate', 'accurate'));
        ram.title = 'Fast shares RAM directly with the GE. Accurate emulates the PSP data cache and uncached aliases.';
        cpuConfig.emulateDataCache = localStorage.getItem('jspspemu.ramAccess') === 'accurate';
        ram.value = cpuConfig.emulateDataCache ? 'accurate' : 'fast';
        ram.addEventListener('change', () => {
            cpuConfig.emulateDataCache = ram.value === 'accurate';
            localStorage.setItem('jspspemu.ramAccess', ram.value);
            setDataCache?.(cpuConfig.emulateDataCache);
        });
        this.addField('RAM access', ram);

        this.addRenderToggle('Colors', 'enableColors');
        this.addRenderToggle('Antialiasing', 'antialiasing');
        this.addRenderToggle('Textures', 'enableTextures');
        this.addRenderToggle('Skinning', 'enableSkinning');
        this.addRenderToggle('Bilinear filtering', 'enableBilinear');
        const scaling = document.createElement('select');
        scaling.id = 'texture-scaling';
        scaling.add(new Option('Off', 'off'));
        scaling.add(new Option('Bicubic', 'bicubic'));
        scaling.add(new Option('xBRZ', 'xbrz'));
        scaling.title = 'Magnify textures above 1× in Fast mode with bilinear filtering. xBRZ uses 2× or 4× on the GPU.';
        const saved = localStorage.getItem('jspspemu.textureScaling');
        driver.textureScaling = saved === 'off' || saved === 'bicubic' ? saved : 'xbrz';
        scaling.value = driver.textureScaling;
        scaling.addEventListener('change', () => {
            driver.textureScaling = scaling.value as DebugRenderer['textureScaling'];
            localStorage.setItem('jspspemu.textureScaling', scaling.value);
            driver.redrawLastTransfer();
        });
        this.addField('Texture scaling', scaling);
        this.addRenderToggle('Precise blending', 'preciseBlending');
        this.addRenderToggle('Fast 16-bit blending', 'fastBlend16Bit').title =
            'Avoid framebuffer copies for compatible RGB565, RGBA5551 and RGBA4444 draws. Precise blending takes precedence.';
        if (driver.supportsLazyReadback) this.addRenderToggle('Lazy framebuffer readback', 'enableLazyReadback');
        this.freezeButton = this.addButton('Freeze frame', () => this.setFrozen(this.freezeButton.getAttribute('aria-pressed') !== 'true'));
        this.dumpButton = this.addButton('Dump frame commands', dumpCommands);
        this.setGameActive(false);
    }

    setVisible(visible: boolean) {
        this.visible = visible;
        if (visible) this.renderStats(this.driver.stats, webgpuCounters);
        else this.setFrozen(false);
    }

    setGameActive(active: boolean) {
        this.freezeButton.disabled = this.dumpButton.disabled = !active;
        if (!active) {
            this.setFrozen(false);
            this.renderStats(new GpuStats());
        }
    }

    private renderStats(stats: GpuStats, metrics = counters) {
        for (const [key] of metrics) {
            const element = this.values.get(key)!;
            const value = stats[key];
            let formatted = numberToSeparator(value);
            if (key === 'timePerFrame') formatted = `${value.toFixed(0)} ms`;
            if (key === 'textureBytesChecked' || key === 'webgpuUploadBytes') formatted = numberToFileSize(value);
            if (element.textContent !== formatted) element.textContent = formatted;
        }
    }

    private setFrozen(frozen: boolean) {
        this.freezeButton.setAttribute('aria-pressed', String(frozen));
        this.freezeGpu(frozen);
    }

    private addField(name: string, field: HTMLInputElement | HTMLSelectElement) {
        const label = document.createElement('label');
        label.append(name, field);
        this.actions.append(label);
    }

    private addButton(name: string, action: () => void) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'button secondary';
        button.textContent = name;
        button.addEventListener('click', action);
        this.actions.append(button);
        return button;
    }

    private addRenderToggle(name: string, key: 'enableColors' | 'antialiasing' | 'enableTextures' | 'enableSkinning' |
                            'enableBilinear' | 'preciseBlending' | 'fastBlend16Bit' | 'enableLazyReadback') {
        const button = this.addButton(name, () => {
            this.driver[key] = !this.driver[key];
            button.setAttribute('aria-pressed', String(this.driver[key]));
            this.driver.redrawLastTransfer();
        });
        button.setAttribute('aria-pressed', String(this.driver[key]));
        return button;
    }
}
