import type {TextureScaling} from '../core/gpu/webgpu/texture_scaler';
import type {PresentationRenderSize, PresentationSettings} from '../core/gpu/webgpu/presentation';
import type {DisplayFrameBuffer} from '../core/display';
import type {GpuStats} from '../core/gpu/gpu_stats';
import type {BatchesTransfer, DisplayFrameState} from '../core/gpu/gpu_vertex';
import {defaultFastBlend16Bit} from '../core/gpu/webgpu/commands';
import {Memory} from '../core/memory';
import {PixelConverter, PixelFormat} from '../core/pixelformat';
import {Signal0} from '../global/utils';
import {playerAssetUrl} from './player_execution';
import {GeResult, GeWorkerMemory, GpuWorkerControl, GpuWorkerReply, GpuWorkerSettings, gpuWorkerSettings,
    supportsGeWorker} from './gpu_worker_protocol';

export class WorkerPspDrawDriver {
    readonly onDraw = new Signal0();
    readonly supportsLazyReadback = false;
    enableLazyReadback = false;
    enableColors = true;
    enableTextures = true;
    enableSkinning = true;
    enableBilinear = true;
    textureScaling: TextureScaling = 'off';
    preciseBlending = false;
    fastBlend16Bit: boolean = defaultFastBlend16Bit;
    antialiasing = false;
    drawRatio = 1;

    private readonly shared = GeWorkerMemory.create();
    private readonly worker = new Worker(playerAssetUrl('gpu_worker.js'));
    private readonly replies = new Map<number, {resolve: (reply: GpuWorkerReply) => void; reject: (error: Error) => void}>();
    private sequence = 0;
    private requestId = 0;
    private failure?: Error;
    private lastTransfer: BatchesTransfer | null = null;
    private pending?: {sequence: number; transfer: BatchesTransfer; active: () => boolean;
        complete: (shown: boolean) => void; fail: (error: Error) => void};
    private presenting?: {frame: DisplayFrameBuffer; result: Promise<boolean>};

    static async create(canvas: HTMLCanvasElement, stats: GpuStats, memory: Memory) {
        if (!crossOriginIsolated || !supportsGeWorker() || typeof canvas.transferControlToOffscreen !== 'function') {
            throw new Error('The GE worker needs OffscreenCanvas and cross-origin isolation. Use npm run serve:isolated for local testing.');
        }
        const driver = new WorkerPspDrawDriver(memory, stats, canvas.width, canvas.height);
        try {
            const offscreen = canvas.transferControlToOffscreen();
            await driver.request({kind: 'init', canvas: offscreen, shared: driver.shared.buffer}, [offscreen]);
            return driver;
        } catch (error) {
            driver.worker.terminate();
            throw error;
        }
    }

    private constructor(private memory: Memory, readonly stats: GpuStats, private width: number, private height: number) {
        this.worker.onmessage = ({data}: MessageEvent<GpuWorkerReply>) => {
            const reply = this.replies.get(data.id);
            if (!reply) return;
            this.replies.delete(data.id);
            if (data.error) reply.reject(new Error(data.error));
            else reply.resolve(data);
        };
        this.worker.onerror = event => this.fail(new Error(event.message || 'The GE worker stopped.'));
        this.worker.onmessageerror = () => this.fail(new Error('Could not read the GE worker reply.'));
    }

    private fail(error: Error) {
        this.failure = error;
        const pending = this.pending;
        this.pending = undefined;
        pending?.fail(error);
        for (const reply of this.replies.values()) reply.reject(error);
        this.replies.clear();
    }

    private request(control: GpuWorkerControl, transfer: Transferable[] = []) {
        return new Promise<GpuWorkerReply>((resolve, reject) => {
            if (this.failure) return reject(this.failure);
            const id = ++this.requestId;
            this.replies.set(id, {resolve, reject});
            try { this.worker.postMessage({...control, id}, transfer); }
            catch (error) { this.replies.delete(id); reject(error); }
        });
    }

    private settings(): GpuWorkerSettings {
        const options = Object.fromEntries(gpuWorkerSettings.map(key => [key, this[key]]));
        return {...options, width: this.width, height: this.height} as GpuWorkerSettings;
    }

    private guestVram() { return this.memory.getPointerU8Array(Memory.DEFAULT_FRAME_ADDRESS, Memory.EDRAM_SIZE); }

    readonly poll = () => {
        const pending = this.pending;
        if (!pending || Atomics.load(this.shared.status, GeResult.Sequence) !== pending.sequence) return;
        if (this.shared.status[GeResult.Failed]) {
            this.fail(new Error('The GE worker failed to render a batch.'));
            return;
        }
        this.pending = undefined;
        try {
            if (!pending.active()) {
                pending.complete(false);
                return;
            }
            this.shared.applyOutput(this.memory);
            this.lastTransfer = pending.transfer;
            this.stats.webgpuBufferCount = this.shared.status[GeResult.Buffers];
            this.stats.webgpuUploadBytes = this.shared.status[GeResult.UploadBytes];
            this.stats.textureChecks = this.shared.status[GeResult.TextureChecks];
            this.stats.textureBytesChecked = this.shared.status[GeResult.TextureBytes];
            this.stats.presentedFrames = Math.max(this.stats.presentedFrames, this.shared.status[GeResult.PresentedFrames]);
            this.onDraw.dispatch();
            pending.complete(!!this.shared.status[GeResult.DisplayMatches]);
        } catch (error) {
            pending.fail(error instanceof Error ? error : new Error(String(error)));
        }
    };

    drawBatchesTransfer(transfer: BatchesTransfer, display: DisplayFrameBuffer, active: () => boolean, onComplete: (shown: boolean) => void) {
        if (this.failure) return Promise.reject(this.failure);
        if (this.pending) return Promise.reject(new Error('The GE worker already has a batch in flight.'));
        const sequence = ++this.sequence;
        this.shared.input.set(this.guestVram());
        this.memory.takeCpuVramWriteRanges();
        const buffer = transfer.buffer.slice(0);
        const completion = new Promise<void>((resolve, reject) => {
            this.pending = {sequence, transfer, active, complete: shown => { onComplete(shown); resolve(); }, fail: reject};
            try {
                this.worker.postMessage({kind: 'draw', sequence, transfer: {...transfer, buffer},
                    settings: this.settings(), translation: this.memory.vramTranslation, display}, [buffer]);
            } catch (error) {
                this.pending = undefined;
                reject(error);
            }
        });
        void this.shared.wait(sequence).then(this.poll, error => {
            if (this.pending?.sequence === sequence) this.fail(error);
        });
        return completion;
    }

    async reset() {
        // A stopped game can still have a batch on the worker. Drain its publication before loading another game.
        if (this.pending) {
            await this.shared.wait(this.pending.sequence);
            this.poll();
        }
        await this.request({kind: 'reset'});
        this.lastTransfer = null;
    }

    presentDisplay(frame: DisplayFrameBuffer) {
        if (Memory.isVramAddress(frame.address) && frame.pixelFormat <= PixelFormat.RGBA_8888 &&
            this.memory.hasCpuVramWrites(this.memory.mapVramAddress(frame.address),
                PixelConverter.getSizeInBytes(frame.pixelFormat, frame.bufferWidth * 272))) return Promise.resolve(false);
        if (this.presenting) {
            const previous = this.presenting.frame;
            return previous.address === frame.address && previous.pixelFormat === frame.pixelFormat &&
                previous.bufferWidth === frame.bufferWidth ? this.presenting.result : Promise.resolve(false);
        }
        const result = this.request({kind: 'present', frame}).then(({shown, frames, generated}) => {
            if (generated !== undefined) this.stats.generatedFrames = generated;
            if (frames !== undefined) this.stats.presentedFrames = Math.max(this.stats.presentedFrames, frames);
            return !!shown;
        }).finally(() => { this.presenting = undefined; });
        this.presenting = {frame, result};
        return result;
    }

    captureFrame(): DisplayFrameState {
        const vertices = this.shared.vertexState;
        return {transfer: this.lastTransfer, normal: vertices.slice(0, 3), texcoord: vertices.slice(3, 5),
            transferNormal: vertices.slice(5, 8), transferTexcoord: vertices.slice(8, 10)};
    }

    restoreFrame(frame: DisplayFrameState | undefined) {
        this.lastTransfer = frame?.transfer ?? null;
        if (frame) {
            this.shared.vertexState.set(frame.normal, 0);
            this.shared.vertexState.set(frame.texcoord, 3);
            this.shared.vertexState.set(frame.transferNormal, 5);
            this.shared.vertexState.set(frame.transferTexcoord, 8);
        }
        const vram = this.guestVram().slice();
        void this.request({kind: 'restore', frame, vram, translation: this.memory.vramTranslation}, [vram.buffer])
            .catch(error => this.fail(error));
    }

    redrawLastTransfer() { void this.request({kind: 'redraw', settings: this.settings()}).catch(error => this.fail(error)); }
    setPresentation(settings: PresentationSettings, size?: PresentationRenderSize) {
        if (size) this.setFramebufferSize(size.width, size.height);
        void this.request({kind: 'presentation', settings, size}).catch(error => this.fail(error));
    }
    setFramebufferSize(width: number, height: number) { this.width = width; this.height = height; }
    getFramebufferSize() { return {width: this.width, height: this.height}; }

    async startShaderProfile() { await this.request({kind: 'shaderProfileStart'}); }
    async stopShaderProfile() {
        const {shaderProfile} = await this.request({kind: 'shaderProfileStop'});
        if (!shaderProfile) throw new Error('Shader profile is unavailable.');
        return shaderProfile;
    }
}
