import {GpuStats} from '../gpu_stats';
import {GPUBufferUsage, GPUMapMode} from './flags';
import type {ShaderProfiler} from './shader_profiler';

type WritePixels = (destination: Uint8Array, pixels: Uint32Array) => void;

// RGBA, depth, and native 16-bit words at the emulated resolution.
export const snapshotBytesPerPixel = 10;

export interface FramebufferReadbackRows {
    firstColorRow: number;
    colorRows: number;
    depthRows: number;
    stencil: boolean;
    columns: number;
}

interface SnapshotRowProbe {
    read(x: number, y: number): number | undefined;
    waitForRow(y: number): Promise<void> | undefined;
    pixels(): Uint32Array | undefined;
    physicalDepth?(): Uint8Array | undefined;
}

// CPU visibility checks often revisit the same rows. Predict only the rows,
// then copy their values from each new immutable submission.
export class SnapshotRowProbeCache {
    private readonly buffers: GPUBuffer[] = [];
    private low = 0;
    private high = 0;
    private remaining = 0;
    private staged?: {buffer: GPUBuffer; top: number; height: number; translated: boolean};
    private static readonly maxRows = 96;
    private static readonly shortColorRows = 16;

    constructor(private device: GPUDevice, private stats: GpuStats, private width: number,
                private wholePlaneRows = 0, private shortColorBursts = false) {}

    get hasPrediction() { return this.remaining > 0; }

    remember(y: number) {
        const low = Math.min(this.low, y), high = Math.max(this.high, y);
        if (!this.remaining || high - low >= SnapshotRowProbeCache.maxRows) {
            this.low = this.high = y;
        } else {
            this.low = low;
            this.high = high;
        }
        // A surface may be submitted several times before the CPU samples it.
        this.remaining = this.shortColorBursts ? 8 : 4;
    }

    stage(encoder: GPUCommandEncoder, source: GPUBuffer, first: number, end: number, planeOffset = 0,
          layout: 'linear' | 'physicalDepth' = 'linear') {
        if (!this.remaining) return;
        this.remaining--;
        // Keep a margin around color checks. Translated depth reads can
        // publish the whole plane so adjacent CPU loads can use VRAM directly.
        const margin = Math.min(12, (SnapshotRowProbeCache.maxRows - (this.high - this.low + 1)) >> 1);
        const top = this.wholePlaneRows ? first : Math.max(first, this.low - margin);
        const height = (this.wholePlaneRows ? end : Math.min(end, this.high + margin + 1)) - top;
        if (height <= 0) return;
        const translated = layout === 'physicalDepth';
        const pitch = this.width * (translated ? 2 : 4);
        const size = height * pitch;
        let buffer = this.buffers.find(b => b.mapState === 'unmapped' && b.size >= size);
        if (!buffer) {
            // A short color band can be packed repeatedly before the first map completes.
            // Keep the extra buffers small because each color surface has its own pool.
            const extra = this.buffers.length >= 2;
            if (extra && (!this.shortColorBursts || height > SnapshotRowProbeCache.shortColorRows || this.buffers.length >= 4)) return;
            const rows = extra ? SnapshotRowProbeCache.shortColorRows : this.wholePlaneRows || SnapshotRowProbeCache.maxRows;
            buffer = this.device.createBuffer({size: rows * this.width * 4,
                usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST});
            this.stats.webgpuBufferCount++;
            this.buffers.push(buffer);
        }
        encoder.copyBufferToBuffer(source, planeOffset + top * pitch, buffer, 0, size);
        this.staged = {buffer, top, height, translated};
    }

    submitted(): SnapshotRowProbe | undefined {
        if (!this.staged) return;
        const {buffer, top, height, translated} = this.staged;
        this.staged = undefined;
        const width = this.width;
        const size = height * width * (translated ? 2 : 4);
        let pixels: Uint32Array | undefined;
        let depth: Uint8Array | undefined;
        const ready = buffer.mapAsync(GPUMapMode.READ, 0, size).then(() => {
            if (buffer.mapState !== 'mapped') return;
            try {
                const mapped = buffer.getMappedRange(0, size);
                if (translated) depth = new Uint8Array(mapped).slice();
                else pixels = new Uint32Array(mapped).slice();
            } finally { buffer.unmap(); }
        }, () => { /* An evicted surface can cancel the map. The regular probe remains available. */ });
        return {
            read: (x: number, y: number) => pixels?.[(y - top) * width + x],
            waitForRow: (y: number) => !pixels && !depth && y >= top && y < top + height ? ready : undefined,
            pixels: () => pixels,
            ...(translated ? {physicalDepth: () => depth} : {}),
        };
    }

    dispose() {
        for (const buffer of this.buffers) buffer.destroy();
        this.stats.webgpuBufferCount -= this.buffers.length;
    }
}

export class FramebufferSnapshot {
    private pixels?: Uint32Array;
    prefetchedDepth?: SnapshotRowProbe;
    private references = 1;

    constructor(private read: () => Uint32Array, private recycle?: () => void, readonly buffer?: GPUBuffer,
                private probeDepth?: (x: number, y: number) => number | undefined,
                private probeColor?: (x: number, y: number, channel?: number) => number | undefined,
                private fullColorOnly = false) {}

    readPixels() { return this.pixels ??= this.read(); }

    // At a GE read barrier the worker can yield while the host finishes a
    // group of draws. Keep snapshots immutable if another read wins the race.
    static async mapColors(device: GPUDevice, staging: GPUBuffer, sources: FramebufferSnapshot[], size: number) {
        if (staging.mapState !== 'unmapped') return;
        const snapshots = sources.filter(s => s.fullColorOnly && s.buffer && !s.pixels &&
            s.buffer.size === size / 4 * snapshotBytesPerPixel);
        if (!snapshots.length || snapshots.length * size > staging.size) return;
        const encoder = device.createCommandEncoder();
        snapshots.forEach((s, i) => encoder.copyBufferToBuffer(s.buffer!, 0, staging, size * i, size));
        device.queue.submit([encoder.finish()]);
        snapshots.forEach(s => s.keep());
        try {
            let bytes: ArrayBuffer;
            try {
                await staging.mapAsync(GPUMapMode.READ, 0, size * snapshots.length);
                bytes = staging.getMappedRange(0, size * snapshots.length);
            } catch {
                // Disposal can cancel the map or destroy a just-mapped
                // buffer. Readers still have the synchronous download.
                return;
            }
            try {
                snapshots.forEach((s, i) => s.pixels ??= new Uint32Array(bytes, i * size, size / 4).slice());
            } finally { staging.unmap(); }
        } finally {
            snapshots.forEach(s => s.release());
        }
    }

    // The staging buffer can already be recycled. Only compare pixels that
    // have actually been downloaded, without starting another GPU readback.
    matchesColor(words: Uint32Array, mask = -1) {
        const pixels = this.pixels;
        if (!pixels || words.length > pixels.length) return false;
        for (let i = 0; i < words.length; i++) if ((pixels[i] ^ words[i]) & mask) return false;
        return true;
    }

    readDepth(x: number, y: number) { return this.pixels ? undefined : this.probeDepth?.(x, y); }
    readColor(x: number, y: number, channel?: number) {
        return this.pixels ? undefined : this.probeColor?.(x, y, channel);
    }
    keep() { this.references++; }

    retainDepth(write: WritePixels) {
        return this.retain(write, () => {
            const prefetched = this.prefetchedDepth?.pixels();
            if (prefetched) return prefetched;
            const data = this.readPixels();
            return data.subarray(data.length / 2);
        });
    }

    retain(write: WritePixels, read = () => this.readPixels()) {
        this.keep();
        return (destination?: Uint8Array) => {
            try {
                if (destination) write(destination, read());
            } finally {
                this.release();
            }
        };
    }

    release() {
        if (--this.references === 0) this.recycle?.();
    }
}

const downloadShader = /* wgsl */ `
@group(0) @binding(0) var<storage, read> pixels: array<u32>;
@group(0) @binding(1) var<uniform> rows: vec4u;
override width: u32;

@vertex fn corner(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
    return vec4f(f32((i << 1u) & 2u) * 2.0 - 1.0, f32(i & 2u) * 2.0 - 1.0, 0.0, 1.0);
}
@fragment fn encode(@builtin(position) position: vec4f) -> @location(0) vec4f {
    let count = arrayLength(&pixels) * 4u / ${snapshotBytesPerPixel}u;
    let y = u32(position.y);
    let x = u32(position.x);
    if y < rows.y { return vec4f(unpack4x8unorm(pixels[(rows.x + y) * width + x]).rgb, 1.0); }
    let row = y - rows.y;
    var stencil = 0u;
    var depth = 0u;
    if rows.w != 0u && row < rows.y { stencil = pixels[(rows.x + row) * width + x] >> 24u; }
    if row < rows.z { depth = pixels[count + row * width + x]; }
    return vec4f(vec3f(f32(stencil), f32(depth & 255u), f32((depth >> 8u) & 255u)) / 255.0, 1.0);
}
`;

export class LazyFramebufferReadback {
    shaderProfiler?: ShaderProfiler;
    private readonly buffers = new Map<GPUBuffer, GPUBindGroup>();
    private readonly available: GPUBuffer[] = [];
    private readonly rows: GPUBuffer;
    private readonly rowData = new Uint32Array(4);
    private refreshCanvas = false;

    static async create(device: GPUDevice, stats: GpuStats, width: number, height: number) {
        if (typeof OffscreenCanvas === 'undefined') return undefined;
        const canvas = new OffscreenCanvas(width, height * 2);
        const outputCanvas = new OffscreenCanvas(width, height * 2);
        const context = canvas.getContext('webgpu') as GPUCanvasContext | null;
        const output = outputCanvas.getContext('2d', {alpha: false, willReadFrequently: true, colorSpace: 'srgb'});
        if (!context || !output) return undefined;
        try {
            const format = navigator.gpu.getPreferredCanvasFormat();
            context.configure({device, format, alphaMode: 'opaque', colorSpace: 'srgb'});
            const shader = device.createShaderModule({code: downloadShader});
            const pipeline = await device.createRenderPipelineAsync({layout: 'auto', vertex: {module: shader, entryPoint: 'corner'},
                fragment: {module: shader, entryPoint: 'encode', constants: {width}, targets: [{format}]}});
            const readback = new LazyFramebufferReadback(device, stats, canvas, context, output, pipeline);
            if (readback.verifyBytes()) return readback;
            readback.dispose();
            return undefined;
        } catch {
            context.unconfigure();
            return undefined;
        }
    }

    private constructor(private device: GPUDevice, private stats: GpuStats, private canvas: OffscreenCanvas,
                        private context: GPUCanvasContext, private output: OffscreenCanvasRenderingContext2D,
                        private pipeline: GPURenderPipeline) {
        this.rows = device.createBuffer({size: this.rowData.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST});
        this.stats.webgpuBufferCount++;
    }

    private allocate(size: number) {
        const buffer = this.device.createBuffer({size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC});
        this.buffers.set(buffer, this.device.createBindGroup({layout: this.pipeline.getBindGroupLayout(0), entries: [
            {binding: 0, resource: {buffer}}, {binding: 1, resource: {buffer: this.rows}},
        ]}));
        this.stats.webgpuBufferCount++;
        return buffer;
    }

    private verifyBytes() {
        const {width, height} = this.canvas;
        const count = width * height / 2;
        const buffer = this.allocate(count * snapshotBytesPerPixel);
        this.available.push(buffer);
        const check = (mask: number) => {
            const colors = Uint32Array.from({length: 256}, (_, index) => {
                const i = index ^ mask;
                return (i << 24) | ((i ^ 0x55) << 16) | ((255 - i) << 8) | i;
            });
            const depths = Uint32Array.from({length: 256}, (_, index) => {
                const i = index ^ mask;
                return (i << 8) | (255 - i);
            });
            this.device.queue.writeBuffer(buffer, width * 4, colors);
            this.device.queue.writeBuffer(buffer, count * 4, depths);
            const data = this.download(buffer, {firstColorRow: 1, colorRows: 1, depthRows: 1, stencil: true, columns: colors.length});
            return colors.every((color, i) => color === data[width + i] && depths[i] === data[data.length / 2 + i]);
        };
        try {
            if (check(0) && check(255)) return true;
            // Some canvas implementations keep the first image until the
            // drawing buffer is replaced, even after another GPU submission.
            this.refreshCanvas = true;
            return check(0) && check(255);
        } catch {
            return false;
        }
    }

    capture(size: number, rows: FramebufferReadbackRows) {
        let buffer = this.available.pop();
        // Retire idle buffers from the old layout before counting bytes.
        // Outstanding snapshots keep their original layout until released.
        while (buffer && buffer.size !== size) {
            this.buffers.delete(buffer);
            buffer.destroy();
            this.stats.webgpuBufferCount--;
            buffer = this.available.pop();
        }
        if (!buffer) {
            // TRXKICK can pin up to 16 earlier snapshots alongside the
            // active color, depth and effect targets. Allow smaller pages
            // to share the original budget of 16 full 512×512 snapshots.
            if (this.buffers.size >= 24) return undefined;
            let bytes = size;
            for (const live of this.buffers.keys()) bytes += live.size;
            if (bytes > 16 * 512 * 512 * snapshotBytesPerPixel) return undefined;
            buffer = this.allocate(size);
        }
        // Small effects are often sampled in runs. One probe followed by a
        // bulk read waits on the GPU twice. Resolve these on first access,
        // bounding both the canvas read and the pitched CPU allocation.
        const small = rows.columns <= 64 && rows.depthRows <= 64 && rows.firstColorRow + rows.colorRows <= 64;
        // Nearby visibility probes can share one GPU wait. Cache one small
        // window per immutable snapshot and fall back to bulk outside it.
        let tile: {left: number, top: number, width: number, height: number, data: Uint8ClampedArray} | undefined;
        const probe = rows.depthRows && !small ? (x: number, y: number) => {
            const bottom = Math.min(rows.depthRows, this.canvas.height);
            if (x < 0 || y < 0 || x >= rows.columns || y >= bottom) return;
            if (!tile) {
                const width = Math.min(rows.columns, 32), height = Math.min(bottom, 32);
                const left = Math.max(0, Math.min(x - 16, rows.columns - width));
                const top = Math.max(0, Math.min(y - 16, bottom - height));
                this.rowData.set([0, 0, rows.depthRows, 0]);
                tile = {left, top, width, height, data: this.readRegion(buffer, left, top, width, height)};
            }
            const dx = x - tile.left, dy = y - tile.top;
            if (dx < 0 || dy < 0 || dx >= tile.width || dy >= tile.height) return;
            const i = (dy * tile.width + dx) * 4;
            return tile.data[i + 1] | (tile.data[i + 2] << 8);
        } : undefined;
        const color = rows.colorRows ? (x: number, y: number, channel?: number) => {
            if (x >= rows.columns || y < rows.firstColorRow || y >= rows.firstColorRow + rows.colorRows) return;
            // Encode one row at a time. Alpha is the red channel of the
            // stencil plane directly below it, as in the bulk download.
            if (channel === undefined) {
                // Return RGB and stencil in a single canvas read.
                this.rowData.set([y, 1, 0, Number(rows.stencil)]);
                const data = this.readRegion(buffer, x, 0, 1, rows.stencil ? 2 : 1);
                return data[0] | (data[1] << 8) | (data[2] << 16) | ((rows.stencil ? data[4] : 255) << 24);
            }
            const alpha = channel === 3;
            if (alpha && !rows.stencil) return 255;
            this.rowData.set([y, 1, 0, Number(alpha)]);
            return this.readRegion(buffer, x, Number(alpha), 1, 1)[alpha ? 0 : channel];
        } : undefined;
        const fullColorOnly = !rows.depthRows && !rows.firstColorRow && rows.columns === this.canvas.width &&
            rows.columns * rows.colorRows * snapshotBytesPerPixel === size;
        return {buffer, snapshot: new FramebufferSnapshot(() => this.download(buffer, rows), () => this.available.push(buffer),
            buffer, probe, color, fullColorOnly)};
    }

    private readRegion(buffer: GPUBuffer, x: number, y: number, columns: number, readRows: number) {
        if (this.refreshCanvas) this.canvas.width = this.canvas.width;
        this.device.queue.writeBuffer(this.rows, 0, this.rowData);
        const encoder = this.device.createCommandEncoder();
        const pass = encoder.beginRenderPass({label: 'framebuffer readback encoding', colorAttachments: [
            {view: this.context.getCurrentTexture().createView(), loadOp: 'clear', storeOp: 'store'},
        ]});
        pass.setPipeline(this.pipeline);
        pass.setBindGroup(0, this.buffers.get(buffer)!);
        pass.setViewport(x, y, columns, readRows, 0, 1);
        pass.draw(3);
        pass.end();
        this.device.queue.submit([encoder.finish()]);

        // Reading the WebGPU canvas waits for its drawing buffer. Encode the
        // stencil and depth as opaque RGB so canvas alpha cannot change a byte.
        const start = this.shaderProfiler?.beginHostOperation();
        this.output.drawImage(this.canvas, x, y, columns, readRows, 0, 0, columns, readRows);
        const pixels = this.output.getImageData(0, 0, columns, readRows).data;
        this.shaderProfiler?.endHostOperation('synchronous framebuffer readback', start);
        return pixels;
    }

    private download(buffer: GPUBuffer, {firstColorRow, colorRows, depthRows, stencil, columns}: FramebufferReadbackRows) {
        const {width, height} = this.canvas;
        const readRows = colorRows + Math.max(stencil ? colorRows : 0, depthRows);
        const count = buffer.size / snapshotBytesPerPixel;
        if (height < readRows) {
            this.canvas.height = this.output.canvas.height = count * 2 / width;
        }
        this.rowData.set([firstColorRow, colorRows, depthRows, Number(stencil)]);
        const data = this.readRegion(buffer, 0, 0, columns, readRows);
        const words = new Uint32Array(data.buffer, data.byteOffset, data.byteLength / 4);
        // getImageData owns a fresh opaque RGBA buffer. A full-pitch RGB565
        // snapshot without depth already has the required color layout.
        const fullRows = firstColorRow === 0 && columns === width;
        if (fullRows && !depthRows && !stencil) return words;
        // Matching planes can be unpacked in place: consume all stencil
        // bytes before replacing the second plane with the depth values.
        const plane = Math.max(firstColorRow + colorRows, depthRows) * width;
        const pixels = fullRows && colorRows === depthRows ? words : new Uint32Array(plane * 2);
        const colorCount = colorRows * columns;
        for (let y = 0; y < colorRows; y++) {
            const base = (firstColorRow + y) * width;
            for (let x = 0, i = y * columns; x < columns; x++, i++) {
                const alpha = stencil ? words[colorCount + i] << 24 : 0xff000000;
                pixels[base + x] = (words[i] & 0xffffff) | alpha;
            }
        }
        for (let y = 0; y < depthRows; y++) {
            const base = plane + y * width;
            for (let x = 0, i = colorCount + y * columns; x < columns; x++, i++) {
                pixels[base + x] = (words[i] >>> 8) & 0xffff;
            }
        }
        return pixels;
    }

    dispose() {
        for (const buffer of this.buffers.keys()) buffer.destroy();
        this.rows.destroy();
        this.stats.webgpuBufferCount -= this.buffers.size + 1;
        this.context.unconfigure();
    }
}
