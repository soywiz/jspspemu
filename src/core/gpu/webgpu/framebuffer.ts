import {GPUTextureUsage, GPUBufferUsage, GPUMapMode} from './flags';
import {Memory} from '../../memory';
import {PixelConverter, PixelFormat} from '../../pixelformat';
import {GpuState, TextureState} from '../gpu_state';
import {GpuStats} from '../gpu_stats';
import type {ResidentTextureSource} from '../gpu_vertex';
import type {DisplayFrameBuffer} from '../../display';
import {FramebufferSnapshot, LazyFramebufferReadback} from './readback';

export const drawWidth = 512;
export const drawHeight = 272;
export const depthFormat = 'depth24plus-stencil8';

function colorTarget(state: GpuState) {
    const format = state.drawPixelFormat;
    if (format > PixelFormat.RGBA_8888) return;
    const bytes = PixelConverter.getSizeInBytes(format, 1);
    const stride = state.frameBuffer.width & 0x7fc;
    const offset = state.frameBuffer.lowAddress & (Memory.EDRAM_SIZE - 16);
    const width = Math.min(drawWidth, stride);
    const rows = Math.min(drawHeight, Math.floor((Memory.EDRAM_SIZE - offset) / (stride * bytes)));
    if (!width || !rows) return;
    return {address: Memory.DEFAULT_FRAME_ADDRESS + offset, width, rows, stride, format, bytes,
        size: (stride * (rows - 1) + width) * bytes};
}
type ColorTarget = NonNullable<ReturnType<typeof colorTarget>>;
type VramWrite = ReturnType<Memory['deferVramWrite']>;

interface ColorSurface {
    target?: ColorTarget;
    color: GPUTexture;
    attachment: GPURenderPassColorAttachment;
    packGroups: Map<GPUBuffer, GPUBindGroup>;
    resolveGroup?: GPUBindGroup;
    stencil?: GPUBuffer;
    write?: {start: number; pending: VramWrite; snapshot: FramebufferSnapshot; firstRow: number; endRow: number};
}

interface SnapshotRows {
    snapshot: FramebufferSnapshot;
    offset: number;
    first: number;
    end: number;
}

export class ResidentFramebufferTexture implements ResidentTextureSource {
    private references = 1;
    private texture?: GPUTexture;
    view?: GPUTextureView;
    private readonly memoryRows: {first: number; rows: number; data: Uint8Array}[] = [];
    private readonly bytes: number;

    constructor(private snapshots: SnapshotRows[], private width: number, private height: number,
                private stride: number, private format: PixelFormat, memory: Memory, address: number,
                private dispose?: () => void) {
        this.bytes = PixelConverter.getSizeInBytes(format, 1);
        for (const {snapshot} of snapshots) snapshot.keep();
        const pitch = stride * this.bytes;
        const captureGap = (first: number, end: number) => {
            if (first === end) return;
            const rows = end - first;
            const size = (rows - 1) * pitch + width * this.bytes;
            this.memoryRows.push({first, rows, data: memory.readBytes(address + first * pitch, size).slice()});
        };
        try {
            let first = 0;
            for (const range of snapshots) {
                captureGap(first, range.first);
                first = range.end;
            }
            captureGap(first, height);
        } catch (error) {
            this.release();
            throw error;
        }
    }

    upload(device: GPUDevice, encoder: GPUCommandEncoder, stats: GpuStats) {
        const size = [this.width, this.height];
        this.texture = device.createTexture({size, format: 'rgba8unorm', usage: GPUTextureUsage.COPY_DST | GPUTextureUsage.TEXTURE_BINDING});
        for (const {snapshot, offset, first, end} of this.snapshots) {
            encoder.copyBufferToTexture({buffer: snapshot.buffer!, offset: offset * 4, bytesPerRow: drawWidth * 4},
                {texture: this.texture, origin: [0, first]}, [this.width, end - first]);
        }
        for (const {first, rows, data} of this.memoryRows) {
            const rgba = this.bytes === 4 ? data : PixelConverter.decode(this.format, data, new Uint32Array(data.byteLength / 2));
            device.queue.writeTexture({texture: this.texture, origin: [0, first]}, rgba,
                {bytesPerRow: this.stride * 4}, [this.width, rows]);
            stats.webgpuUploadBytes += rgba.byteLength;
        }
        return this.view = this.texture.createView();
    }

    read() {
        const data = new Uint8Array(this.stride * this.height * this.bytes);
        const pixels = this.bytes === 4 ? new Uint32Array(data.buffer) : new Uint16Array(data.buffer);
        for (const {first, data: rows} of this.memoryRows) data.set(rows, first * this.stride * this.bytes);
        for (const {snapshot, offset, first, end} of this.snapshots) {
            const source = snapshot.readPixels();
            for (let y = first; y < end; y++) {
                const start = offset + (y - first) * drawWidth;
                if (this.bytes === 4) {
                    pixels.set(source.subarray(start, start + this.width), y * this.stride);
                } else {
                    for (let x = 0; x < this.width; x++) {
                        pixels[y * this.stride + x] = PixelConverter.packFramebufferColor(this.format, source[start + x], 0);
                    }
                }
            }
        }
        return data;
    }

    retain() { this.references++; }

    release() {
        if (--this.references) return;
        this.texture?.destroy();
        for (const {snapshot} of this.snapshots) snapshot.release();
        this.dispose?.();
    }
}

const transferShader = /* wgsl */ `
@group(0) @binding(0) var color: texture_2d<f32>;
@group(0) @binding(1) var depth: texture_depth_2d;
@group(0) @binding(2) var stencil: texture_2d<u32>;
@group(0) @binding(3) var<storage, read_write> pixels: array<u32>;
@group(0) @binding(4) var<uniform> rows: vec4u;

@compute @workgroup_size(8, 8)
fn pack(@builtin(global_invocation_id) id: vec3u) {
    let ratio = textureDimensions(color).x / 512u;
    if id.y < rows.y {
        let y = rows.x + id.y;
        let pos = vec2u(id.x, y) * ratio + ratio / 2u;
        let rgb = textureLoad(color, pos, 0).rgb;
        var pixel = pack4x8unorm(vec4f(rgb,0));
        if rows.w != 0u {
            pixel |= textureLoad(stencil, pos, 0).x << 24u;
        } else {
            // Texturing from the snapshot sees the PSP's RGB565 values even
            // when the render attachment uses higher precision for blending.
            pixel &= 0x00f8fcf8u;
            pixel |= ((pixel >> 5u) & 0x00070007u) | ((pixel >> 6u) & 0x00000300u) | 0xff000000u;
        }
        pixels[y * 512u + id.x] = pixel;
    }
    if id.y < rows.z {
        let pos = id.xy * ratio + ratio / 2u;
        let index = id.y * 512u + id.x;
        pixels[512u * 272u + index] = u32(round(textureLoad(depth, pos, 0) * 65535.0));
    }
}

@vertex fn corner(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
    return vec4f(f32((i << 1u) & 2u) * 2.0 - 1.0, f32(i & 2u) * 2.0 - 1.0, 0, 1);
}
@fragment fn resolve(@builtin(position) coord: vec4f) -> @location(0) vec4f {
    let xy = vec2i(coord.xy) * 2;
    return (textureLoad(color,xy,0) + textureLoad(color,xy+vec2i(1,0),0) +
            textureLoad(color,xy+vec2i(0,1),0) + textureLoad(color,xy+vec2i(1,1),0)) * 0.25;
}
`;

// Render offscreen. The swap chain image expires on presentation, while GE
// color, depth and stencil contents survive until overwritten by the guest.
export class Framebuffer {
    readonly depth: GPUTexture;
    readonly previousColor: GPUTexture;
    readonly previousDepth: GPUTexture;
    readonly pass: GPURenderPassDescriptor;
    readonly width: number;
    readonly height: number;
    private readonly packed: GPUBuffer;
    private readonly mapped: GPUBuffer;
    private readonly pack: GPUComputePipeline;
    private readonly packRows: GPUBuffer;
    private readonly packRowData = new Uint32Array(4);
    private readonly resolve?: GPURenderPipeline;
    private readonly depthView: GPUTextureView;
    private readonly stencilView: GPUTextureView;
    private readonly scratch: ColorSurface;
    private readonly surfaces = new Map<number, ColorSurface>();
    private readonly residentTextures = new WeakMap<FramebufferSnapshot, Map<string, ResidentFramebufferTexture>>();
    private surface: ColorSurface;
    private reloadColor = false;
    private readonly uploadPixels = new Uint32Array(drawWidth * drawHeight);
    private readonly uploadStencil: Uint8Array;
    private readonly scaled: Uint32Array;
    private target?: ColorTarget;
    private presented?: ColorTarget;
    private readyToPresent = false;
    private depthOffset = 0;
    private depthStride = 0;
    private firstColorRow = drawHeight;
    private endColorRow = 0;
    private validColorRows?: {first: number; end: number};
    private lastPixels?: Uint32Array;
    private stagedSnapshot?: FramebufferSnapshot;
    private stagedNoWrites = false;
    private disposed = false;
    allowLazyReadback = true;

    constructor(private device: GPUDevice, private context: GPUCanvasContext, private memory: Memory,
                private stats: GpuStats, readonly ratio: number, supersample: boolean, private lazyReadback?: LazyFramebufferReadback) {
        this.width = drawWidth * ratio;
        this.height = drawHeight * ratio;
        this.uploadStencil = new Uint8Array(this.width * this.height);
        this.scaled = new Uint32Array(this.width * this.height);
        const size = [this.width, this.height];
        const usage = GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST;
        const attachments = usage | GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC;
        this.depth = device.createTexture({size, format: depthFormat, usage: attachments});
        this.depthView = this.depth.createView({aspect: 'depth-only'});
        this.stencilView = this.depth.createView({aspect: 'stencil-only'});
        this.previousColor = device.createTexture({size, format: 'rgba8unorm', usage});
        this.previousDepth = device.createTexture({size, format: depthFormat, usage});
        const bytes = drawWidth * drawHeight * 8;
        this.packed = device.createBuffer({size: bytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC});
        this.mapped = device.createBuffer({size: bytes, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ});
        this.packRows = device.createBuffer({size: this.packRowData.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST});
        stats.webgpuBufferCount += 3;
        const module = device.createShaderModule({code: transferShader});
        this.pack = device.createComputePipeline({layout: 'auto', compute: {module, entryPoint: 'pack'}});
        if (supersample) {
            this.resolve = device.createRenderPipeline({layout: 'auto', vertex: {module, entryPoint: 'corner'},
                fragment: {module, entryPoint: 'resolve', targets: [{format: 'rgba8unorm'}]}});
        }
        this.surface = this.scratch = this.createColorSurface();
        this.pass = {
            colorAttachments: [this.surface.attachment],
            depthStencilAttachment: {view: this.depth.createView(), depthLoadOp: 'load', depthStoreOp: 'store',
                stencilLoadOp: 'load', stencilStoreOp: 'store'},
        };
        const encoder = device.createCommandEncoder();
        encoder.beginRenderPass({...this.pass, depthStencilAttachment: {...this.pass.depthStencilAttachment!,
            depthLoadOp: 'clear', depthClearValue: 1}}).end();
        device.queue.submit([encoder.finish()]);
    }

    get color() { return this.surface.color; }

    private createColorSurface(target?: ColorTarget): ColorSurface {
        const color = this.device.createTexture({size: [this.width,this.height], format: 'rgba8unorm',
            usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.COPY_SRC | GPUTextureUsage.RENDER_ATTACHMENT});
        const view = color.createView();
        const resolveGroup = this.resolve && this.device.createBindGroup({layout: this.resolve.getBindGroupLayout(0), entries: [
            {binding: 0, resource: view},
        ]});
        const stencil = target && PixelConverter.framebufferStencilBits(target.format) ? this.device.createBuffer({
            size: this.width * this.height, usage: GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST,
        }) : undefined;
        if (stencil) this.stats.webgpuBufferCount++;
        return {target, color, attachment: {view, loadOp: 'load', storeOp: 'store'}, packGroups: new Map(), resolveGroup, stencil};
    }

    private packTo(buffer: GPUBuffer) {
        const groups = this.surface.packGroups;
        let group = groups.get(buffer);
        if (!group) {
            group = this.device.createBindGroup({layout: this.pack.getBindGroupLayout(0), entries: [
                {binding: 0, resource: this.surface.attachment.view}, {binding: 1, resource: this.depthView},
                {binding: 2, resource: this.stencilView}, {binding: 3, resource: {buffer}},
                {binding: 4, resource: {buffer: this.packRows}},
            ]});
            groups.set(buffer, group);
        }
        return group;
    }

    private disposeColorSurface(surface: ColorSurface) {
        surface.color.destroy();
        if (surface.stencil) {
            surface.stencil.destroy();
            this.stats.webgpuBufferCount--;
        }
    }

    private selectColorSurface(target?: ColorTarget) {
        if (!target) return this.scratch;
        const cached = this.surfaces.get(target.address);
        this.surfaces.delete(target.address);
        if (cached?.target?.format === target.format && cached.target.stride === target.stride) {
            this.surfaces.set(target.address, cached);
            return cached;
        }
        if (cached) this.disposeColorSurface(cached);
        // Keep both display buffers resident alongside smaller effect targets.
        // At higher render scales, keep the smaller cache to bound VRAM usage.
        const limit = this.ratio <= 2 ? 8 : 4;
        if (this.surfaces.size === limit) {
            const [address, oldest] = this.surfaces.entries().next().value!;
            this.surfaces.delete(address);
            this.disposeColorSurface(oldest);
        }
        const surface = this.createColorSurface(target);
        this.surfaces.set(target.address, surface);
        return surface;
    }

    invalidateColor() {
        this.reloadColor = true;
        this.surface.write = undefined;
    }

    // Keep the front buffer on the canvas while the GE draws the back buffer.
    // Present once the display latches its address, including swaps at vblank.
    presentDisplay(frame: DisplayFrameBuffer) {
        const matches = (target?: ColorTarget) => target && target.address === (frame.address & Memory.MASK) &&
            target.stride === frame.bufferWidth && target.format === frame.pixelFormat &&
            !this.memory.hasCpuVramWrites(target.address, target.size);
        if (this.readyToPresent && matches(this.target)) {
            const encoder = this.device.createCommandEncoder();
            this.present(encoder);
            this.device.queue.submit([encoder.finish()]);
            this.stats.presentedFrames++;
        }
        return !!matches(this.presented);
    }

    get colorStride() { return this.target?.stride ?? drawWidth; }
    get rows() { return this.target?.rows ?? drawHeight; }

    captureTexture(texture: TextureState) {
        const format = texture.pixelFormat;
        if ((format !== PixelFormat.RGBA_8888 && format !== PixelFormat.RGBA_5650) || texture.swizzled || texture.mipmapMaxLevel) return;
        const mip = texture.mipmap;
        if (!Memory.isVramAddress(mip.address) || (mip.address & Memory.EDRAM_SIZE)) return;
        const address = this.memory.mapVramAddress(mip.address);
        const {rowStride: stride, sampledWidth: width, sampledHeight: height} = mip;
        const bytes = PixelConverter.getSizeInBytes(format, 1);
        const endAddress = address + ((height - 1) * stride + width) * bytes;
        if (!width || (address & (bytes - 1)) || endAddress > Memory.DEFAULT_FRAME_ADDRESS + Memory.EDRAM_SIZE) return;
        const ranges: SnapshotRows[] = [];
        for (const {target, write} of this.surfaces.values()) {
            if (!target || target.format !== format || target.stride !== stride || !write?.snapshot.buffer ||
                !this.memory.hasPendingVramWrite(write.start, write.pending)) continue;
            const delta = (address - target.address) / bytes;
            const y = Math.floor(delta / stride), x = delta - y * stride;
            const first = Math.max(0, write.firstRow - y), end = Math.min(height, write.endRow - y);
            if (first >= end || x + width > target.width) continue;
            const offset = (y + first) * drawWidth + x;
            ranges.push({snapshot: write.snapshot, offset, first, end});
        }
        if (!ranges.length) return;
        if (ranges.length === 1 && ranges[0].first === 0 && ranges[0].end === height) {
            const {snapshot, offset} = ranges[0];
            let textures = this.residentTextures.get(snapshot);
            if (!textures) this.residentTextures.set(snapshot, textures = new Map());
            const key = `${offset}:${width}:${height}`;
            const cached = textures.get(key);
            if (cached) {
                cached.retain();
                return cached;
            }
            const source = new ResidentFramebufferTexture(ranges, width, height, stride, format, this.memory, address, () => textures.delete(key));
            textures.set(key, source);
            return source;
        }
        // A texture may include padding above a scissored draw or cross into the
        // next framebuffer. Only fetch the rows that have no matching GPU source.
        ranges.sort((a, b) => a.first - b.first);
        return new ResidentFramebufferTexture(ranges, width, height, stride, format, this.memory, address);
    }

    changesTarget(state: GpuState, writesDepth: boolean) {
        const next = colorTarget(state);
        return next?.address !== this.target?.address || next?.format !== this.target?.format ||
            next?.stride !== this.target?.stride || (writesDepth && this.depthStride !== 0 &&
            (this.depthOffset !== (state.depthTest.bufferOffset & (Memory.EDRAM_SIZE - 16)) ||
             this.depthStride !== state.depthTest.bufferStride));
    }

    select(state: GpuState, writesDepth: boolean, encoder: GPUCommandEncoder) {
        this.readyToPresent = false;
        const changed = this.changesTarget(state, false);
        const restore = changed || this.reloadColor;
        this.reloadColor = false;
        if (changed) {
            this.target = colorTarget(state);
            this.surface = this.selectColorSurface(this.target);
            this.pass.colorAttachments = [this.surface.attachment];
        }
        if (writesDepth) {
            this.depthOffset = state.depthTest.bufferOffset & (Memory.EDRAM_SIZE - 16);
            this.depthStride = state.depthTest.bufferStride;
        }
        const target = this.target;
        if (!target) return;
        const dirty = this.memory.takeCpuVramWrites(target.address, target.size);
        if (!restore && !dirty) return;
        const {write, stencil} = this.surface;
        // If VRAM still points to this snapshot, those rows have not been
        // touched by the CPU or another render target since they were drawn.
        const resident = !dirty && write && this.memory.hasPendingVramWrite(write.start, write.pending) ? write : undefined;
        if (target.format === PixelFormat.RGBA_5650) {
            this.validColorRows = resident?.firstRow === 0 && resident.endRow === target.rows ? undefined :
                {first: resident?.firstRow ?? target.rows, end: resident?.endRow ?? 0};
            return;
        }
        this.validColorRows = undefined;
        if (resident?.firstRow === 0 && resident.endRow === target.rows) {
            if (stencil) encoder.copyBufferToTexture({buffer: stencil, bytesPerRow: this.width},
                {texture: this.depth, aspect: 'stencil-only'}, [this.width,this.height]);
            return;
        }
        this.uploadColorRows(target, 0, target.rows);
    }

    ensureColorRows(y: number, height: number) {
        const target = this.target, valid = this.validColorRows;
        if (!target || !valid) return;
        const first = Math.min(target.rows, Math.floor(y / this.ratio));
        const end = Math.min(target.rows, Math.ceil((y + height) / this.ratio));
        if (first === end) return;
        // Earlier draws in this encoder only accessed the valid interval.
        // Queue uploads of its missing rows cannot overwrite those draws.
        if (valid.first >= valid.end) {
            this.uploadColorRows(target, first, end);
            valid.first = first;
            valid.end = end;
        } else {
            if (first < valid.first) this.uploadColorRows(target, first, valid.first);
            if (end > valid.end) this.uploadColorRows(target, valid.end, end);
            valid.first = Math.min(valid.first, first);
            valid.end = Math.max(valid.end, end);
        }
        if (valid.first === 0 && valid.end === target.rows) this.validColorRows = undefined;
    }

    private uploadColorRows(target: ColorTarget, first: number, end: number) {
        const {address, width, stride, format, bytes} = target;
        const size = ((end - first - 1) * stride + width) * bytes;
        const source = this.memory.getPointerU8Array(address + first * stride * bytes, size);
        const rgba = bytes === 4 ? new Uint32Array(source.buffer, source.byteOffset, size / 4) :
            PixelConverter.decode(format, source, this.uploadPixels.length >= size / 2
                ? this.uploadPixels.subarray(0, size / 2) : new Uint32Array(size / 2));
        const stencil = PixelConverter.framebufferStencilBits(format);
        const hostWidth = width * this.ratio, hostHeight = (end - first) * this.ratio;
        for (let y = 0; y < hostHeight; y++) {
            const row = Math.floor(y / this.ratio) * stride;
            for (let x = 0; x < hostWidth; x++) {
                const pixel = rgba[row + Math.floor(x / this.ratio)];
                this.scaled[y * this.width + x] = pixel;
                if (stencil) this.uploadStencil[y * this.width + x] = pixel >>> 24;
            }
        }
        this.device.queue.writeTexture({texture: this.color, origin: [0, first * this.ratio]}, this.scaled,
            {bytesPerRow: this.width * 4}, [hostWidth, hostHeight]);
        this.stats.webgpuUploadBytes += hostWidth * hostHeight * 4;
        if (stencil) {
            this.device.queue.writeTexture({texture: this.depth, aspect: 'stencil-only'}, this.uploadStencil,
                {bytesPerRow: this.width}, [this.width, this.height]);
            this.stats.webgpuUploadBytes += this.uploadStencil.byteLength;
        }
    }

    present(encoder: GPUCommandEncoder) {
        this.ensureColorRows(0, this.height);
        this.presented = this.target;
        this.readyToPresent = false;
        const texture = this.context.getCurrentTexture();
        if (this.resolve) {
            const pass = encoder.beginRenderPass({colorAttachments: [
                {view: texture.createView(), loadOp: 'clear', storeOp: 'store'},
            ]});
            pass.setPipeline(this.resolve);
            pass.setBindGroup(0, this.surface.resolveGroup!);
            pass.draw(3);
            pass.end();
        } else {
            encoder.copyTextureToTexture({texture: this.color}, {texture}, [this.width, this.height]);
        }
    }

    markColorRows(y: number, height: number) {
        this.firstColorRow = Math.min(this.firstColorRow, Math.floor(y / this.ratio));
        this.endColorRow = Math.max(this.endColorRow, Math.ceil((y + height) / this.ratio));
    }

    stage(encoder: GPUCommandEncoder) {
        this.readyToPresent = true;
        const color = this.colorWriteRows();
        const depthRows = this.depthRows;
        this.stagedNoWrites = !!this.target && !color && !depthRows;
        if (this.stagedNoWrites) return;
        const stencil = this.target?.format !== PixelFormat.RGBA_5650;
        const rows = {firstColorRow: color?.first ?? 0, colorRows: color ? color.end - color.first : 0, depthRows, stencil};
        const deferred = this.target && this.allowLazyReadback ? this.lazyReadback?.capture(this.packed.size, rows) : undefined;
        this.stagedSnapshot = deferred?.snapshot;
        // The mapped path also supplies the headless screenshot. Keep the full
        // layout there and only scope the snapshots consumed through VRAM.
        const colorRows = deferred ? rows.colorRows : drawHeight;
        const packedDepthRows = deferred ? depthRows : drawHeight;
        this.packRowData.set([deferred ? rows.firstColorRow : 0, colorRows, packedDepthRows, Number(stencil)]);
        this.device.queue.writeBuffer(this.packRows, 0, this.packRowData);
        const pass = encoder.beginComputePass();
        pass.setPipeline(this.pack);
        pass.setBindGroup(0, this.packTo(deferred?.buffer ?? this.packed));
        pass.dispatchWorkgroups(drawWidth / 8, Math.ceil(Math.max(colorRows, packedDepthRows) / 8));
        pass.end();
        if (!deferred) encoder.copyBufferToBuffer(this.packed, 0, this.mapped, 0, this.packed.size);
        const stencilBuffer = this.surface.stencil;
        if (stencilBuffer && color) encoder.copyTextureToBuffer({texture: this.depth, aspect: 'stencil-only'},
            {buffer: stencilBuffer, bytesPerRow: this.width}, [this.width,this.height]);
    }

    readback(): true | Promise<false> {
        if (this.stagedNoWrites) {
            this.stagedNoWrites = false;
            this.firstColorRow = drawHeight;
            this.endColorRow = 0;
            this.depthStride = 0;
            return true;
        }
        const snapshot = this.stagedSnapshot;
        this.stagedSnapshot = undefined;
        if (!snapshot) return this.readMapped();
        this.storeSnapshot(snapshot);
        return true;
    }

    private async readMapped(): Promise<false> {
        await this.mapped.mapAsync(GPUMapMode.READ);
        if (this.disposed) return false;
        const data = new Uint32Array(this.mapped.getMappedRange()).slice();
        this.mapped.unmap();
        this.lastPixels = data;
        this.storeSnapshot(new FramebufferSnapshot(() => data));
        return false;
    }

    private colorWriteRows() {
        const target = this.target;
        if (!target || this.firstColorRow >= target.rows) return;
        let first = this.firstColorRow, end = Math.min(this.endColorRow, target.rows);
        const previous = this.surface.write;
        const supersedes = previous && first <= previous.endRow && end >= previous.firstRow &&
            this.memory.hasPendingVramWrite(previous.start, previous.pending) ? previous : undefined;
        // A new snapshot can replace adjoining dirty rows that are still resident.
        if (supersedes) {
            first = Math.min(first, supersedes.firstRow);
            end = Math.max(end, supersedes.endRow);
        }
        return {target, first, end, supersedes};
    }

    private get depthRows() {
        return this.depthStride ? Math.min(drawHeight, Math.floor((Memory.EDRAM_SIZE - this.depthOffset) / (this.depthStride * 2))) : 0;
    }

    private storeSnapshot(snapshot: FramebufferSnapshot) {
        const color = this.colorWriteRows();
        if (color) this.surface.write = this.storeColor(color.target, snapshot, color.first, color.end, color.supersedes);
        this.firstColorRow = drawHeight;
        this.endColorRow = 0;
        if (this.depthStride) {
            this.storeDepth(this.depthOffset, this.depthStride, snapshot);
            this.depthStride = 0;
        }
        snapshot.release();
    }

    private storeColor(target: ColorTarget, snapshot: FramebufferSnapshot, firstRow: number, endRow: number,
                       supersedes?: ColorSurface['write']) {
        const {address, stride, width, bytes, format} = target;
        const pitch = stride * bytes;
        const start = address + firstRow * pitch;
        const size = (endRow - firstRow - 1) * pitch + width * bytes;
        const pending = this.memory.deferVramWrite(start, size, pitch, snapshot.retain((destination, data) => {
            const pixels = bytes === 4 ? new Uint32Array(destination.buffer, destination.byteOffset, size / 4)
                : new Uint16Array(destination.buffer, destination.byteOffset, size / 2);
            for (let y = firstRow; y < endRow; y++) {
                const row = (y - firstRow) * stride;
                if (bytes === 4) {
                    pixels.set(data.subarray(y * drawWidth, y * drawWidth + width), row);
                } else {
                    for (let x = 0; x < width; x++) {
                        const pixel = data[y * drawWidth + x];
                        pixels[row + x] = PixelConverter.packFramebufferColor(format, pixel, 0, pixel >>> 24);
                    }
                }
            }
        }), start, {supersedes, writtenRowBytes: width * bytes});
        return {start, pending, snapshot, firstRow, endRow};
    }

    private storeDepth(offset: number, stride: number, snapshot: FramebufferSnapshot) {
        const memory = this.memory;
        const width = Math.min(drawWidth, stride);
        const rows = this.depthRows;
        if (!width || !rows) return;
        // Depth words use the deswizzled eDRAM mirror.
        const address = Memory.DEFAULT_FRAME_ADDRESS + Memory.EDRAM_SIZE * 3 + offset;
        const rowBytes = stride * 2;
        const range = memory.vramMappedRange(address, (rows - 1) * rowBytes + width * 2);
        memory.deferVramWrite(range.start, range.size, rowBytes, snapshot.retain((destination, data) => {
            for (let y = 0; y < rows; y++) {
                for (let x = 0; x < width;) {
                    const virtual = address + y * rowBytes + x * 2;
                    const run = memory.vramContiguousBytes(virtual, (width - x) * 2) / 2;
                    let physical = memory.mapVramAddress(virtual) - range.start;
                    for (let n = 0; n < run; n++, physical += 2) {
                        const z = data[drawWidth * drawHeight + y * drawWidth + x + n];
                        destination[physical] = z;
                        destination[physical + 1] = z >>> 8;
                    }
                    x += run;
                }
            }
        }), address);
    }

    readFramebuffer() {
        const pixels = new Uint32Array(480 * drawHeight);
        const target = this.target;
        let source = this.lastPixels;
        let pitch = drawWidth;
        if (target) {
            const bytes = this.memory.getPointerU8Array(target.address, target.size);
            source = PixelConverter.decode(target.format, bytes, new Uint32Array(target.size / target.bytes));
            pitch = target.stride;
        }
        if (source) for (let y = 0; y < drawHeight; y++) {
            pixels.set(source.subarray(y * pitch, y * pitch + 480), (drawHeight - 1 - y) * 480);
        }
        return new Uint8Array(pixels.buffer);
    }

    dispose() {
        this.disposed = true;
        this.stagedSnapshot?.release();
        this.disposeColorSurface(this.scratch);
        for (const surface of this.surfaces.values()) this.disposeColorSurface(surface);
        this.depth.destroy();
        this.previousColor.destroy();
        this.previousDepth.destroy();
        this.packed.destroy();
        this.mapped.destroy();
        this.packRows.destroy();
        this.stats.webgpuBufferCount -= 3;
    }
}
