import type {TextureScaling} from '../core/gpu/webgpu/texture_scaler';
import type {PresentationRenderSize, PresentationSettings} from '../core/gpu/webgpu/presentation';
import {Memory} from '../core/memory';
import type {DisplayFrameBuffer} from '../core/display';
import type {BatchesTransfer, DisplayFrameState} from '../core/gpu/gpu_vertex';
import type {GpuStats} from '../core/gpu/gpu_stats';
import type {WebGpuPspDrawDriver} from '../core/gpu/webgpu/driver';
import type {ShaderProfile} from '../core/gpu/webgpu/shader_profiler';

export const vramPageSize = 4096;
const pages = Memory.EDRAM_SIZE / vramPageSize;

export const enum GeResult {
    Sequence, Failed, Buffers, UploadBytes, TextureChecks, TextureBytes, PresentedFrames, DisplayMatches,
}

export const gpuWorkerSettings = ['enableColors', 'enableTextures', 'enableSkinning', 'enableBilinear', 'preciseBlending',
    'textureScaling', 'fastBlend16Bit', 'antialiasing', 'drawRatio'] as const;
export type GpuWorkerSettings = Record<Exclude<typeof gpuWorkerSettings[number], 'drawRatio' | 'textureScaling'>, boolean> &
    {textureScaling: TextureScaling; drawRatio: number; width: number; height: number; enableLazyReadback?: boolean};
export type GpuWorkerStats = Omit<GpuStats, 'onStats' | 'updateAndReset'>;

export type GpuWorkerControl =
    {kind: 'init'; canvas: OffscreenCanvas; shared: SharedArrayBuffer} |
    {kind: 'initLists'; canvas: OffscreenCanvas; mainRamSize: number; ram: SharedArrayBuffer | WebAssembly.Memory; mailbox: SharedArrayBuffer; port: MessagePort} |
    {kind: 'reset'} |
    {kind: 'present'; frame: DisplayFrameBuffer} |
    {kind: 'presentation'; settings: PresentationSettings; size?: PresentationRenderSize} |
    {kind: 'redraw'; settings: GpuWorkerSettings} |
    {kind: 'listStats'} |
    {kind: 'shaderProfileStart' | 'shaderProfileStop'} |
    {kind: 'freezeLists'; frozen: boolean} |
    {kind: 'dumpLists'} |
    {kind: 'restore'; frame: DisplayFrameState | undefined; vram: Uint8Array; translation: number};

export type GpuWorkerRequest = (GpuWorkerControl & {id: number}) |
    {kind: 'draw'; sequence: number; transfer: BatchesTransfer; settings: GpuWorkerSettings; translation: number; display: DisplayFrameBuffer};

export type GpuPlayerControl = Extract<GpuWorkerControl, {kind: 'presentation' | 'redraw' | 'listStats' | 'freezeLists' | 'dumpLists' |
    'shaderProfileStart' | 'shaderProfileStop'}>;

export function configureGpuDriver(driver: Pick<WebGpuPspDrawDriver, 'getFramebufferSize' | 'setFramebufferSize' | 'antialiasing'>,
                                   settings: GpuWorkerSettings) {
    const {width, height, ...options} = settings;
    const previous = driver.getFramebufferSize();
    const antialiasing = driver.antialiasing;
    Object.assign(driver, options);
    if (previous.width !== width || previous.height !== height || antialiasing !== driver.antialiasing) {
        driver.setFramebufferSize(width, height);
    }
}

export interface GpuWorkerReply {
    id: number;
    shown?: boolean;
    frames?: number;
    generated?: number;
    error?: string;
    stats?: GpuWorkerStats;
    shaderProfile?: ShaderProfile;
}

export type AsyncAtomics = typeof Atomics & {
    waitAsync?: (values: Int32Array, index: number, expected: number, timeout: number) => {value: string | Promise<string>};
};

export function supportsGeWorker() {
    return typeof SharedArrayBuffer !== 'undefined' && !!(Atomics as AsyncAtomics).waitAsync;
}

export class GeWorkerMemory {
    static create() {
        return new GeWorkerMemory(new SharedArrayBuffer(72 + pages + 2 * Memory.EDRAM_SIZE));
    }

    readonly status = new Int32Array(this.buffer, 0, 8);
    readonly vertexState = new Float32Array(this.buffer, 32, 10);
    readonly changed = new Uint8Array(this.buffer, 72, pages);
    readonly input = new Uint8Array(this.buffer, 72 + pages, Memory.EDRAM_SIZE);
    readonly output = new Uint8Array(this.buffer, 72 + pages + Memory.EDRAM_SIZE, Memory.EDRAM_SIZE);

    constructor(readonly buffer: SharedArrayBuffer) {}

    async wait(sequence: number) {
        while (true) {
            const completed = Atomics.load(this.status, GeResult.Sequence);
            if (completed >= sequence) return;
            const result = await (Atomics as AsyncAtomics).waitAsync!(this.status, GeResult.Sequence, completed, 15000).value;
            if (result === 'timed-out') throw new Error('The WebGPU worker did not finish its render batch.');
        }
    }

    publish(sequence: number) {
        Atomics.store(this.status, GeResult.Sequence, sequence);
        Atomics.notify(this.status, GeResult.Sequence);
    }

    applyInput(memory: Memory) {
        const base = Memory.DEFAULT_FRAME_ADDRESS;
        const resident = memory.getPointerU8Array(base, Memory.EDRAM_SIZE);
        visitChangedPages(this.input, resident, (_page, offset) => {
            memory.writeUint8Array(base + offset, this.input.subarray(offset, offset + vramPageSize));
        });
    }

    storeOutput(memory: Memory) {
        memory.flushVramWrites();
        const rendered = memory.getPointerU8Array(Memory.DEFAULT_FRAME_ADDRESS, Memory.EDRAM_SIZE);
        this.changed.fill(0);
        visitChangedPages(this.input, rendered, (page, offset) => {
            this.changed[page] = 1;
            this.output.set(rendered.subarray(offset, offset + vramPageSize), offset);
        });
    }

    applyOutput(memory: Memory) {
        const base = Memory.DEFAULT_FRAME_ADDRESS;
        const guest = memory.getPointerU8Array(base, Memory.EDRAM_SIZE);
        const cpuWrites = memory.takeCpuVramWriteRanges();
        const guestWords = words(guest), inputWords = words(this.input);
        let writeIndex = 0;
        for (let page = 0; page < this.changed.length; page++) {
            if (!this.changed[page]) continue;
            const first = page * vramPageSize, end = first + vramPageSize;
            while (writeIndex < cpuWrites.length && cpuWrites[writeIndex].end <= base + first) writeIndex++;
            if ((writeIndex === cpuWrites.length || cpuWrites[writeIndex].start >= base + end) &&
                samePage(guestWords, inputWords, first)) {
                guest.set(this.output.subarray(first, end), first);
                continue;
            }
            for (let offset = first; offset < end; offset++) {
                const address = base + offset;
                while (writeIndex < cpuWrites.length && cpuWrites[writeIndex].end <= address) writeIndex++;
                // CPU stores made since submission take precedence over the earlier GE batch.
                if ((writeIndex === cpuWrites.length || cpuWrites[writeIndex].start > address) && guest[offset] === this.input[offset]) {
                    guest[offset] = this.output[offset];
                }
            }
        }
    }
}

function words(bytes: Uint8Array) { return new Uint32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4); }

function samePage(a: Uint32Array, b: Uint32Array, offset: number) {
    const end = (offset + vramPageSize) / 4;
    for (let index = offset / 4; index < end; index++) if (a[index] !== b[index]) return false;
    return true;
}

function visitChangedPages(a: Uint8Array, b: Uint8Array, visit: (page: number, offset: number) => void) {
    const aWords = words(a), bWords = words(b);
    for (let page = 0; page < pages; page++) {
        const offset = page * vramPageSize;
        if (!samePage(aWords, bWords, offset)) visit(page, offset);
    }
}
