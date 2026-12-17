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
    write?: VramWrite;
    snapshot?: FramebufferSnapshot;
}

const maxColorSurfaces = 4;

export class ResidentFramebufferTexture implements ResidentTextureSource {
    private references = 1;
    private texture?: GPUTexture;
    view?: GPUTextureView;
    private readonly offset: number;

    constructor(private snapshot: FramebufferSnapshot, x: number, y: number, readonly width: number, readonly height: number,
                private stride: number, private dispose: () => void) {
        this.offset = y * drawWidth + x;
        snapshot.keep();
    }

    upload(device: GPUDevice, encoder: GPUCommandEncoder) {
        const size = [this.width, this.height];
        this.texture = device.createTexture({size, format: 'rgba8unorm', usage: GPUTextureUsage.COPY_DST | GPUTextureUsage.TEXTURE_BINDING});
        encoder.copyBufferToTexture({buffer: this.snapshot.buffer!, offset: this.offset * 4, bytesPerRow: drawWidth * 4},
            {texture: this.texture}, size);
        return this.view = this.texture.createView();
    }

    read() {
        const source = this.snapshot.readPixels();
        const pixels = new Uint32Array(this.stride * this.height);
        for (let y = 0; y < this.height; y++) {
            const start = this.offset + y * drawWidth;
            pixels.set(source.subarray(start, start + this.width), y * this.stride);
        }
        return new Uint8Array(pixels.buffer);
    }

    retain() { this.references++; }

    release() {
        if (--this.references) return;
        this.texture?.destroy();
        this.snapshot.release();
        this.dispose();
    }
}

const transferShader = /* wgsl */ `
@group(0) @binding(0) var color: texture_2d<f32>;
@group(0) @binding(1) var depth: texture_depth_2d;
@group(0) @binding(2) var stencil: texture_2d<u32>;
@group(0) @binding(3) var<storage, read_write> pixels: array<u32>;

@compute @workgroup_size(8, 8)
fn pack(@builtin(global_invocation_id) id: vec3u) {
    let ratio = textureDimensions(color).x / 512u;
    let pos = id.xy * ratio + ratio / 2u;
    let index = id.y * 512u + id.x;
    let rgb = textureLoad(color, pos, 0).rgb;
    let alpha = textureLoad(stencil, pos, 0).x;
    pixels[index] = pack4x8unorm(vec4f(rgb,0)) | (alpha << 24u);
    pixels[512u * 272u + index] = u32(round(textureLoad(depth, pos, 0) * 65535.0));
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
    private lastPixels?: Uint32Array;
    private stagedSnapshot?: FramebufferSnapshot;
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
        stats.webgpuBufferCount += 2;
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
        if (this.surfaces.size === maxColorSurfaces) {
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
        if (texture.pixelFormat !== PixelFormat.RGBA_8888 || texture.swizzled || texture.mipmapMaxLevel) return;
        const mip = texture.mipmap;
        if (!Memory.isVramAddress(mip.address) || (mip.address & Memory.EDRAM_SIZE)) return;
        const address = this.memory.mapVramAddress(mip.address);
        const {rowStride: stride, sampledWidth: width, sampledHeight: height} = mip;
        if (!width || (address & 3)) return;
        for (const {target, write, snapshot} of this.surfaces.values()) {
            if (!target || target.format !== texture.pixelFormat || target.stride !== stride || !snapshot?.buffer || !write ||
                address < target.address || !this.memory.hasPendingVramWrite(target.address, write)) continue;
            const offset = (address - target.address) / 4;
            const x = offset % stride, y = Math.floor(offset / stride);
            if (x + width > target.width || y + height > target.rows) continue;
            let textures = this.residentTextures.get(snapshot);
            if (!textures) this.residentTextures.set(snapshot, textures = new Map());
            const key = `${offset}:${width}:${height}`;
            const cached = textures.get(key);
            if (cached) {
                cached.retain();
                return cached;
            }
            const source = new ResidentFramebufferTexture(snapshot, x, y, width, height, stride, () => textures.delete(key));
            textures.set(key, source);
            return source;
        }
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
        // A CPU access or an overlapping GE write retires this VRAM snapshot.
        // While it is still pending, the GPU holds this exact version of the target.
        const {write, stencil} = this.surface;
        if (!dirty && write && this.memory.hasPendingVramWrite(target.address, write)) {
            if (stencil) encoder.copyBufferToTexture({buffer: stencil, bytesPerRow: this.width},
                {texture: this.depth, aspect: 'stencil-only'}, [this.width,this.height]);
            return;
        }
        const {address, size, width, rows, stride, format, bytes} = target;
        const source = this.memory.getPointerU8Array(address, size);
        const rgba = bytes === 4 ? new Uint32Array(source.buffer, source.byteOffset, size / 4) :
            PixelConverter.decode(format, source, this.uploadPixels.length >= size / 2
                ? this.uploadPixels.subarray(0, size / 2) : new Uint32Array(size / 2));
        const hostWidth = width * this.ratio, hostHeight = rows * this.ratio;
        for (let y = 0; y < hostHeight; y++) {
            const row = Math.floor(y / this.ratio) * stride;
            for (let x = 0; x < hostWidth; x++) {
                const pixel = rgba[row + Math.floor(x / this.ratio)];
                this.scaled[y * this.width + x] = pixel;
                this.uploadStencil[y * this.width + x] = pixel >>> 24;
            }
        }
        this.device.queue.writeTexture({texture: this.color}, this.scaled, {bytesPerRow: this.width * 4}, [hostWidth, hostHeight]);
        this.stats.webgpuUploadBytes += hostWidth * hostHeight * 4;
        if (PixelConverter.framebufferStencilBits(format)) {
            this.device.queue.writeTexture({texture: this.depth, aspect: 'stencil-only'}, this.uploadStencil,
                {bytesPerRow: this.width}, [this.width, this.height]);
            this.stats.webgpuUploadBytes += this.uploadStencil.byteLength;
        }
    }

    present(encoder: GPUCommandEncoder) {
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

    stage(encoder: GPUCommandEncoder) {
        this.readyToPresent = true;
        const deferred = this.target && this.allowLazyReadback ? this.lazyReadback?.capture(this.packed.size) : undefined;
        this.stagedSnapshot = deferred?.snapshot;
        const pass = encoder.beginComputePass();
        pass.setPipeline(this.pack);
        pass.setBindGroup(0, this.packTo(deferred?.buffer ?? this.packed));
        pass.dispatchWorkgroups(drawWidth / 8, drawHeight / 8);
        pass.end();
        if (!deferred) encoder.copyBufferToBuffer(this.packed, 0, this.mapped, 0, this.packed.size);
        const stencil = this.surface.stencil;
        if (stencil) encoder.copyTextureToBuffer({texture: this.depth, aspect: 'stencil-only'},
            {buffer: stencil, bytesPerRow: this.width}, [this.width,this.height]);
    }

    readback(): true | Promise<false> {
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

    private storeSnapshot(snapshot: FramebufferSnapshot) {
        if (this.target) {
            this.surface.write = this.storeColor(this.target, snapshot);
            this.surface.snapshot = snapshot;
        }
        if (this.depthStride) {
            this.storeDepth(this.depthOffset, this.depthStride, snapshot);
            this.depthStride = 0;
        }
        snapshot.release();
    }

    private storeColor(target: ColorTarget, snapshot: FramebufferSnapshot) {
        const {address, size, stride, width, rows, bytes, format} = target;
        return this.memory.deferVramWrite(address, size, stride * bytes, snapshot.retain((destination, data) => {
            const pixels = bytes === 4 ? new Uint32Array(destination.buffer, destination.byteOffset, size / 4)
                : new Uint16Array(destination.buffer, destination.byteOffset, size / 2);
            for (let y = 0; y < rows; y++) {
                if (bytes === 4) {
                    pixels.set(data.subarray(y * drawWidth, y * drawWidth + width), y * stride);
                } else {
                    for (let x = 0; x < width; x++) {
                        const pixel = data[y * drawWidth + x];
                        pixels[y * stride + x] = PixelConverter.packFramebufferColor(format, pixel, 0, pixel >>> 24);
                    }
                }
            }
        }));
    }

    private storeDepth(offset: number, stride: number, snapshot: FramebufferSnapshot) {
        const memory = this.memory;
        const width = Math.min(drawWidth, stride);
        const rows = Math.min(drawHeight, Math.floor((Memory.EDRAM_SIZE - offset) / (stride * 2)));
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
        this.stats.webgpuBufferCount -= 2;
    }
}
