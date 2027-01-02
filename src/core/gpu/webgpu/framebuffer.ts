import {GPUTextureUsage, GPUBufferUsage, GPUMapMode} from './flags';
import {Memory, type VramRange} from '../../memory';
import {PixelConverter, PixelFormat} from '../../pixelformat';
import {GpuState, lcdHeight, renderHeight, TextureState, WrapMode} from '../gpu_state';
import {GpuStats} from '../gpu_stats';
import {batchState, getResidentTexture, type BatchesTransfer, type ResidentTextureSource} from '../gpu_vertex';
import {SmallDepthBuffer, type DepthRectangle} from '../gpu_patch_raster';
import {isWebKit} from '../../../global/browser';
import type {VramTransfer} from '../gpu_transfer';
import type {DisplayFrameBuffer} from '../../display';
import type {Rect} from './commands';
import {FramebufferSnapshot, LazyFramebufferReadback, SnapshotRowProbeCache, snapshotBytesPerPixel} from './readback';
import type {PresentationFilter} from './presentation';
import type {ShaderProfiler} from './shader_profiler';

export const drawWidth = 512;
export const lcdWidth = 480;
export const drawHeight = lcdHeight;
export const depthFormat = 'depth24plus-stencil8';
const maxTransferReadback = 4096;
const minBulkColorRows = 32;
const nativeColorReadHistory = 16;
const nativeColorReadWindow = 5;
const minRgbaReadbackRows = 96;
const rgbaReadbackWarmupFrames = 5;
const pitchedDownloadWindow = 2;
const minNativeColorUpload = 8 * 1024;

interface DepthTransferLayout {
    address: number;
    stride: number;
    translation: number;
    rect: DepthRectangle;
    start: number;
    size: number;
    runs: {source: number; physical: number; count: number}[];
    holes: VramRange[];
}

function colorTarget(state: GpuState, pageX?: number) {
    const format = state.drawPixelFormat;
    if (format > PixelFormat.RGBA_8888) return;
    const bytes = PixelConverter.getSizeInBytes(format, 1);
    const stride = state.frameBuffer.width & 0x7fc;
    const offset = (state.frameBuffer.lowAddress & (Memory.EDRAM_SIZE - 16)) + (pageX ?? 0) * bytes;
    const width = pageX === undefined ? Math.min(drawWidth, stride) : Math.min(lcdWidth, stride - pageX);
    let rows = renderHeight(state.data);
    // Narrow stencil effects can keep the LCD viewport. A full-width
    // drawing region bounds the target even as individual scissors shrink.
    if (stride < drawWidth && format !== PixelFormat.RGBA_5650) {
        const scissor = state.clipPlane;
        if (scissor.scissorEnabled) {
            const {x2, y2} = state.region;
            // RGBA8888 effects may sit back to back in VRAM. Require the
            // viewport to confirm the full region before shortening these.
            const viewportWidth = Math.abs(state.viewport.width * 2);
            const viewportHeight = Math.abs(state.viewport.height * 2);
            if (x2 + 1 === stride && scissor.right <= x2 && scissor.bottom <= y2 &&
                (format !== PixelFormat.RGBA_8888 || (viewportWidth === stride && viewportHeight === y2 + 1))) {
                rows = Math.min(rows, y2 + 1);
            } else if (format !== PixelFormat.RGBA_8888 && scissor.right + 1 === stride &&
                viewportWidth === stride && scissor.bottom + 1 === viewportHeight) {
                // Other games leave the region at LCD size.
                rows = Math.min(rows, scissor.bottom + 1);
            }
        }
    }
    const available = Math.floor((Memory.EDRAM_SIZE - offset + (stride - width) * bytes) / (stride * bytes));
    const truncated = rows > available;
    if (truncated) rows = available;
    if (!width || rows <= 0) return;
    return {address: Memory.DEFAULT_FRAME_ADDRESS + offset, width, rows, stride, format, bytes, truncated,
        size: (stride * (rows - 1) + width) * bytes};
}
type ColorTarget = NonNullable<ReturnType<typeof colorTarget>>;

// A 320-row GE region can extend into the next page. Scanout only
// copies the first 272 rows, even when both targets have that region.
function scanoutSize(target: ColorTarget) {
    return target.rows > drawHeight ? target.size - (target.rows - drawHeight) * target.stride * target.bytes : target.size;
}

function sameTarget(a: ColorTarget, b: ColorTarget) {
    return a.address === b.address && a.stride === b.stride && a.format === b.format && a.rows === b.rows && a.width === b.width;
}

// Two independent tile passes may be interleaved by the guest. Keep the
// original order within each target, including the final carried vertex and
// framebuffer. Use one immutable RAM range and any retained GPU snapshots.
export function groupScreenTiles({batches, buffer}: BatchesTransfer, state: GpuState) {
    let ordered: typeof batches | undefined;
    for (let start = 0; start < batches.length;) {
        const source = batches[start];
        if (!source.screenTile) {
            start++;
            continue;
        }
        let first: ColorTarget | undefined, second: ColorTarget | undefined;
        let ramSource: typeof source | undefined;
        const a: typeof batches = [], b: typeof batches = [];
        let end = start, firstRun = 0, prefix = 0;
        for (; end < batches.length; end++) {
            const batch = batches[end];
            if (!batch.screenTile) break;
            if (!getResidentTexture(batch)) {
                if (batch.textureHigh === batch.textureLow ||
                    (ramSource && (batch.textureLow !== ramSource.textureLow || batch.textureHigh !== ramSource.textureHigh))) break;
                ramSource ??= batch;
            }
            state.writeData(batchState(buffer, batch));
            if (state.depthTest.enabled || state.stencil.enabled || state.vertex.normal || state.lightning.enabled) break;
            const target = colorTarget(state);
            if (!target) break;
            first ??= target;
            if (sameTarget(target, first)) {
                a.push(batch);
            } else {
                if (first.address < target.address + target.size && target.address < first.address + first.size) break;
                second ??= target;
                if (!sameTarget(target, second)) break;
                if (!b.length) firstRun = a.length;
                prefix = a.length;
                b.push(batch);
            }
        }
        if (prefix > firstRun) {
            // Stop at the last draw to B. Any trailing A draws must stay last.
            ordered ??= batches.slice();
            let i = start;
            for (let j = 0; j < prefix; j++) ordered[i++] = a[j];
            for (const batch of b) ordered[i++] = batch;
        }
        start = Math.max(start + 1, end);
    }
    return ordered ?? batches;
}

type VramWrite = ReturnType<Memory['deferVramWrite']>;

interface DepthWrite {
    snapshot: FramebufferSnapshot;
    base: number;
    translation: number;
    stride: number;
    rows: number;
}

// Undo the mirror-3 bank permutation at the translation used by the draw.
function depthSampleIndex(offset: number, translation: number) {
    const mask = translation - 32, shift = Math.log2(translation) - 6;
    const byte = offset ^ ((translation << 3) | 0x40);
    return ((byte & ~mask) | (((byte & mask) >>> 1) & mask) | ((byte & 0x20) << shift)) / 2;
}

interface ColorWrite {
    target: ColorTarget;
    start: number;
    pending: VramWrite;
    snapshot: FramebufferSnapshot;
    firstRow: number;
    endRow: number;
    nativeReady?: Promise<void>;
    nativePixels?: Uint8Array;
    clutBands?: WeakMap<Uint8Array, Map<string, ResidentFramebufferTexture>>;
}

interface ColorSurface {
    target?: ColorTarget;
    probes?: SnapshotRowProbeCache;
    color: GPUTexture;
    attachment: GPURenderPassColorAttachment;
    packGroups: Map<GPUBuffer, GPUBindGroup>;
    packDepth?: GPUTexture;
    resolveGroup?: GPUBindGroup;
    stencil?: GPUBuffer;
    scanoutValid?: boolean;
    scanoutDirty?: boolean;
    write?: ColorWrite;
}

interface ColorRestoreBuffers {
    pixels: GPUBuffer;
    rows: GPUBuffer;
    unusedStencil: GPUBuffer;
    groups: WeakMap<ColorSurface, GPUBindGroup>;
}

interface DepthSurface {
    offset: number;
    stride: number;
    texture: GPUTexture;
    view: GPUTextureView;
    depthView: GPUTextureView;
    stencilView: GPUTextureView;
    pendingStencil?: ColorSurface;
    deferredStencil?: ColorSurface;
    alphaGroup?: GPUBindGroup;
    probes?: SnapshotRowProbeCache;
}

type SnapshotDecoder = (encoder: GPUCommandEncoder, owned: GPUBuffer[]) => GPUBuffer;

interface SnapshotRows {
    snapshot: FramebufferSnapshot;
    clut?: {pipeline: GPUComputePipeline; colors: Uint32Array; shift: number};
    sourceStride?: number;
    packed16?: {base: number; format: PixelFormat; runs?: Uint32Array};
    reinterpret?: {format: PixelFormat; decode: SnapshotDecoder};
    decodeWords?: SnapshotDecoder;
    fillMemoryGaps?: boolean;
    depth?: {stride: number; translation: number; linear?: boolean; decode: SnapshotDecoder};
    offset: number;
    first: number;
    end: number;
    x: number;
    width: number;
}

// Sorted strips can overlap vertically. A row is included only when the
// strips together cover its full sampled width.
function forEachRowGap(ranges: SnapshotRows[], height: number, visit: (first: number, end: number) => void) {
    let first = 0;
    for (const range of ranges) {
        if (first < range.first) visit(first, range.first);
        first = Math.max(first, range.end);
    }
    if (first < height) visit(first, height);
}

export class ResidentFramebufferTexture implements ResidentTextureSource {
    private references = 1;
    private texture?: GPUTexture;
    private uploadBuffers?: GPUBuffer[];
    view?: GPUTextureView;
    private readonly memoryRows: {first: number; rows: number; x: number; width: number; stride: number; data: Uint8Array}[] = [];
    private readonly bytes: number;

    constructor(private snapshots: SnapshotRows[], private width: number, private height: number,
                private stride: number, private format: PixelFormat, memory: Memory, address: number,
                private dispose?: () => void, private capturedRows = height, private wrapLast = false, firstRow = 0,
                filterStart = capturedRows) {
        this.bytes = PixelConverter.getSizeInBytes(format, 1);
        for (const {snapshot} of snapshots) snapshot.keep();
        const pitch = stride * this.bytes;
        const captureGap = (first: number, end: number, x = 0, right = width) => {
            const rows = end - first;
            const size = (rows - 1) * pitch + (right - x) * this.bytes;
            const start = address + first * pitch + x * this.bytes;
            if (x && rows > 1) {
                // A pitched TRXKICK leaves a narrow strip at the right edge.
                // Reading the whole span would resolve the GPU copy between rows.
                const rowBytes = (right - x) * this.bytes;
                const view = memory.readDisplay(start, size, pitch, rowBytes);
                const data = new Uint8Array(rows * rowBytes);
                for (let y = 0; y < rows; y++) data.set(view.subarray(y * pitch, y * pitch + rowBytes), y * rowBytes);
                this.memoryRows.push({first, rows, x, width: right - x, stride: right - x, data});
            } else {
                this.memoryRows.push({first, rows, x, width: right - x, stride, data: memory.readBytes(start, size).slice()});
            }
        };
        try {
            forEachRowGap(snapshots, height, (first, end) => {
                const start = Math.max(firstRow, first), limit = Math.min(end, filterStart);
                if (start < limit) captureGap(start, limit);
            });
            let mixedRows: Set<number> | undefined;
            for (const {fillMemoryGaps, first} of snapshots) {
                if (!fillMemoryGaps || first < firstRow || first >= filterStart) continue;
                (mixedRows ??= new Set()).add(first);
            }
            if (mixedRows) for (const y of mixedRows) {
                // Only fetch the missing texels. Reading the whole row would
                // resolve the overlapping render target into shared VRAM.
                const parts = snapshots.filter(part => part.first <= y && y < part.end).sort((a, b) => a.x - b.x);
                let x = 0;
                for (const part of parts) {
                    if (x < part.x) captureGap(y, y + 1, x, part.x);
                    x = Math.max(x, part.x + part.width);
                }
                if (x < width) captureGap(y, y + 1, x);
            }
            const strip = snapshots[0];
            if (!wrapLast && snapshots.length === 1 && !strip.fillMemoryGaps && !strip.x && strip.width < width) {
                captureGap(strip.first, strip.end, strip.width);
            }
            const captureFilterGaps = (row: number) => {
                // A filter row can span display pages and RAM padding.
                let x = 0;
                for (const strip of snapshots) {
                    if (strip.end !== row + 1) continue;
                    if (x < strip.x) captureGap(row, row + 1, x, strip.x);
                    x = strip.x + strip.width;
                }
                if (x < width) captureGap(row, row + 1, x);
            };
            for (let row = filterStart; row < capturedRows; row++) captureFilterGaps(row);
            if (wrapLast) captureFilterGaps(height - 1);
        } catch (error) {
            this.release();
            throw error;
        }
    }

    coversDisplay(snapshot: FramebufferSnapshot) {
        const row = this.snapshots[0];
        // A 512-row texture may include other snapshots below the 272 visible
        // rows. An unfiltered, pixel-aligned LCD copy never samples that tail.
        return row.snapshot === snapshot && !row.offset && !row.first && !row.x && row.width === drawWidth &&
            row.end === drawHeight && this.capturedRows >= drawHeight && !this.wrapLast &&
            this.stride === drawWidth && this.format === PixelFormat.RGBA_8888 && !row.packed16 && !row.depth &&
            !row.sourceStride && !row.reinterpret && this.snapshots.every(other => other === row || other.first >= drawHeight);
    }

    upload(device: GPUDevice, encoder: GPUCommandEncoder, stats: GpuStats) {
        const size = [this.width, this.wrapLast ? this.height : this.capturedRows];
        const palette = this.snapshots[0].clut;
        const usage = GPUTextureUsage.COPY_DST | GPUTextureUsage.TEXTURE_BINDING;
        this.texture = device.createTexture({size, format: 'rgba8unorm',
            usage: palette ? usage | GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.COPY_SRC : usage});
        const view = this.texture.createView();
        for (const {snapshot, offset, first, end, x, width, decodeWords, depth, sourceStride, packed16, reinterpret, clut} of this.snapshots) {
            if (clut) {
                // Keep each queued draw's palette immutable until the batch is released.
                const {pipeline, colors, shift} = clut;
                const runs = packed16?.runs;
                const buffer = device.createBuffer({size: colors.byteLength + 28 + (runs?.byteLength ?? 0),
                    usage: GPUBufferUsage.STORAGE, mappedAtCreation: true});
                (this.uploadBuffers ??= []).push(buffer);
                const data = new Uint32Array(buffer.getMappedRange());
                const base = packed16 ? packed16.base / 4 + offset / 2 : offset;
                data.set([shift, base, end - first, runs ? 0 : packed16 ? drawWidth / 2 : drawWidth, x, width, first]);
                data.set(colors, 7);
                if (runs) data.set(runs, 7 + colors.length);
                buffer.unmap();
                stats.webgpuUploadBytes += buffer.size;
                const pass = encoder.beginComputePass();
                pass.setPipeline(pipeline);
                pass.setBindGroup(0, device.createBindGroup({layout: pipeline.getBindGroupLayout(0), entries: [
                    {binding: 5, resource: {buffer: snapshot.buffer!}}, {binding: 6, resource: view},
                    {binding: 9, resource: {buffer}},
                ]}));
                pass.dispatchWorkgroups(Math.ceil(width / 8), Math.ceil((end - first) / 8));
                pass.end();
                continue;
            }
            const decode = decodeWords ?? depth?.decode ?? reinterpret?.decode;
            const buffer = decode ? decode(encoder, this.uploadBuffers ??= []) : snapshot.buffer!;
            const bytes = packed16 ? 2 : 4;
            const bytesPerRow = depth ? this.stride * 4 : bytes * (sourceStride ?? drawWidth * (decodeWords ? 2 : 1));
            const byteOffset = (packed16?.base ?? 0) + offset * bytes;
            if (depth && bytesPerRow % 256) {
                // A single row needs no WebGPU pitch alignment.
                for (let y = first; y < end; y++) {
                    encoder.copyBufferToTexture({buffer, offset: byteOffset + (y - first) * bytesPerRow},
                        {texture: this.texture, origin: [x, y]}, [width, 1]);
                }
                continue;
            }
            encoder.copyBufferToTexture({buffer, offset: byteOffset, bytesPerRow},
                {texture: this.texture, origin: [x, first]}, [width, end - first]);
        }
        for (const {first, rows, data, x, width, stride} of this.memoryRows) {
            const rgba = this.bytes === 4 ? data : PixelConverter.decode(this.format, data, new Uint32Array(data.byteLength / 2),
                true, palette?.colors, 0, palette?.shift, 0xff);
            device.queue.writeTexture({texture: this.texture, origin: [x, first]}, rgba,
                {bytesPerRow: stride * 4}, [width, rows]);
            stats.webgpuUploadBytes += rgba.byteLength;
        }
        return this.view = view;
    }

    read() {
        const data = new Uint8Array(this.stride * this.height * this.bytes);
        const pixels = this.bytes === 4 ? new Uint32Array(data.buffer) : this.bytes === 2 ? new Uint16Array(data.buffer) : data;
        for (const {first, x, rows, stride, data: bytes} of this.memoryRows) {
            const offset = (first * this.stride + x) * this.bytes;
            if (stride === this.stride) data.set(bytes, offset);
            else {
                const pitch = stride * this.bytes;
                for (let y = 0; y < rows; y++) {
                    data.set(bytes.subarray(y * pitch, (y + 1) * pitch), offset + y * this.stride * this.bytes);
                }
            }
        }
        for (const {snapshot, offset, first, end, x, width, decodeWords, depth, sourceStride, packed16, reinterpret, clut} of this.snapshots) {
            const source = snapshot.readPixels();
            const words = decodeWords ? new Uint16Array(source.buffer, source.byteOffset, source.length * 2) : undefined;
            const pitch = depth ? this.stride : sourceStride ?? drawWidth * (words ? 2 : 1);
            for (let y = first; y < end; y++) {
                const start = offset + (y - first) * pitch;
                const destination = y * this.stride + x;
                if (packed16) {
                    // A native halfword supplies two T8 indices, one T16 index or half a T32 word.
                    const dest = destination * this.bytes, size = width * this.bytes;
                    for (let i = 0; i < size; i += 2) {
                        const runs = packed16.runs;
                        const sample = runs ? runs[((y - first) * width + i / 2) >>> 4] + ((i >>> 1) & 15) : start + i / 2;
                        const pixel = source[sample];
                        const word = PixelConverter.packFramebufferColor(packed16.format, pixel, 0, pixel >>> 24);
                        data[dest + i] = word;
                        if (i + 1 < size) data[dest + i + 1] = word >>> 8;
                    }
                } else if (clut && this.bytes === 1) {
                    data.set(new Uint8Array(source.buffer, source.byteOffset + start * 4, width), destination);
                } else if (clut) {
                    // A save state needs the original indices, before palette lookup.
                    pixels.set(source.subarray(start, start + width), destination);
                } else if (depth) {
                    // A queued texture retains the translation active when drawn.
                    for (let i = 0; i < width; i++) {
                        const sample = depth.linear ? start + i : depthSampleIndex((start + i) * this.bytes, depth.translation);
                        const z = source.length / 2 + Math.floor(sample / depth.stride) * drawWidth + sample % depth.stride;
                        pixels[destination + i] = this.bytes === 2 ? source[z] : source[z] | (source[z + 1] << 16);
                    }
                } else if (words) {
                    pixels.set(words.subarray(start, start + width), destination);
                } else if (this.bytes === 4) {
                    pixels.set(source.subarray(start, start + width), destination);
                } else {
                    for (let i = 0; i < width; i++) {
                        const pixel = source[start + i];
                        pixels[destination + i] = PixelConverter.packFramebufferColor(reinterpret?.format ?? this.format, pixel, 0, pixel >>> 24);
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
        this.uploadBuffers?.forEach(buffer => buffer.destroy());
        for (const {snapshot} of this.snapshots) snapshot.release();
        this.dispose?.();
    }
}

const packAlphaFromColor = 4;
const packWorkgroupSize = 8;
const packColumnsPerWorkgroup = 4 * packWorkgroupSize;

export const transferShader = /* wgsl */ `
@group(0) @binding(0) var color: texture_2d<f32>;
@group(0) @binding(1) var depth: texture_depth_2d;
@group(0) @binding(2) var stencil: texture_2d<u32>;
@group(0) @binding(3) var<storage, read_write> pixels: array<u32>;
@group(0) @binding(4) var<uniform> rows: vec4u;

// Match PixelConverter.packFramebufferColor and unpackToRGBA. The same
// guest word can have different formats when rendered and when sampled.
fn packAlpha(pos: vec2u, rgba: u32) -> u32 {
    if (rows.w & ${packAlphaFromColor}u) != 0u { return rgba >> 24u; }
    return textureLoad(stencil, pos, 0).x;
}

fn pack16(pos: vec2u, format: u32) -> u32 {
    let rgba = pack4x8unorm(textureLoad(color, pos, 0));
    if format == ${PixelFormat.RGBA_5551}u {
        return ((rgba >> 3u) & 31u) | ((rgba >> 6u) & 0x3e0u) | ((rgba >> 9u) & 0x7c00u) |
            ((packAlpha(pos, rgba) & 0x80u) << 8u);
    }
    if format == ${PixelFormat.RGBA_4444}u {
        return ((rgba >> 4u) & 15u) | ((rgba >> 8u) & 0xf0u) | ((rgba >> 12u) & 0xf00u) |
            ((packAlpha(pos, rgba) & 0xf0u) << 8u);
    }
    return ((rgba >> 3u) & 31u) | ((rgba >> 5u) & 0x7e0u) | ((rgba >> 8u) & 0xf800u);
}

fn expand16(word: u32, format: u32) -> u32 {
    if format == ${PixelFormat.RGBA_4444}u {
        let rgba = (word & 15u) | ((word & 0xf0u) << 4u) | ((word & 0xf00u) << 8u) | ((word & 0xf000u) << 12u);
        return rgba * 17u;
    }
    if format == ${PixelFormat.RGBA_5551}u {
        let rgb = ((word & 31u) << 3u) | ((word & 0x3e0u) << 6u) | ((word & 0x7c00u) << 9u);
        return rgb | ((rgb >> 5u) & 0x070707u) | select(0u, 0xff000000u, (word & 0x8000u) != 0u);
    }
    let rgb = ((word & 31u) << 3u) | ((word & 0x7e0u) << 5u) | ((word & 0xf800u) << 8u);
    return rgb | ((rgb >> 5u) & 0x070007u) | ((rgb >> 6u) & 0x0300u) | 0xff000000u;
}

fn pack32(pos: vec2u) -> u32 {
    let rgba = pack4x8unorm(textureLoad(color, pos, 0));
    return (rgba & 0xffffffu) | (packAlpha(pos, rgba) << 24u);
}

fn packPair16(pos: vec2u, step: vec2u, format: u32, index: u32, plane: u32) {
    let left = pack16(pos, format);
    let right = pack16(pos + step, format);
    pixels[2u * plane + index / 2u] = left | (right << 16u);
    pixels[index] = expand16(left, format);
    pixels[index + 1u] = expand16(right, format);
}

fn packDepth(pos: vec2u) -> u32 {
    return u32(round(textureLoad(depth, pos, 0) * 65535.0));
}

// Each lane writes four adjacent native pixels. The snapshot planes keep
// their 512-pixel row pitch, with two native 16-bit pixels per packed word.
@compute @workgroup_size(${packWorkgroupSize}, ${packWorkgroupSize})
fn pack(@builtin(global_invocation_id) id: vec3u) {
    let ratio = textureDimensions(color).x / 512u;
    let plane = 512u * (textureDimensions(color).y / ratio);
    let step = vec2u(ratio, 0);
    let column = id.x * 4u;
    let format = rows.w & 3u;
    if id.y < rows.y {
        let y = rows.x + id.y;
        let pos = vec2u(column, y) * ratio + ratio / 2u;
        let index = y * 512u + column;
        if format == ${PixelFormat.RGBA_8888}u {
            pixels[index] = pack32(pos);
            pixels[index + 1u] = pack32(pos + step);
            pixels[index + 2u] = pack32(pos + 2u * step);
            pixels[index + 3u] = pack32(pos + 3u * step);
        } else {
            packPair16(pos, step, format, index, plane);
            packPair16(pos + 2u * step, step, format, index + 2u, plane);
        }
    }
    if id.y < rows.z {
        let pos = vec2u(column, id.y) * ratio + ratio / 2u;
        let index = plane + id.y * 512u + column;
        pixels[index] = packDepth(pos);
        pixels[index + 1u] = packDepth(pos + step);
        pixels[index + 2u] = packDepth(pos + 2u * step);
        pixels[index + 3u] = packDepth(pos + 3u * step);
    }
}

@group(0) @binding(5) var<storage, read> restorePixels: array<u32>;
@group(0) @binding(6) var restoreColor: texture_storage_2d<rgba8unorm, write>;
@group(0) @binding(7) var<storage, read_write> restoreStencil: array<u32>;
struct RestoreRect { origin: vec2u, width: u32, height: u32, format: u32, stencilOnly: u32 }
@group(0) @binding(8) var<uniform> rect: RestoreRect;
struct TextureClut { shift: u32, offset: u32, rows: u32, pitch: u32, x: u32, width: u32, firstRow: u32, colors: array<u32> }
@group(0) @binding(9) var<storage, read> clut: TextureClut;
override indexBits: u32 = 32u;

@compute @workgroup_size(8, 8)
fn applyClut(@builtin(global_invocation_id) id: vec3u) {
    if id.x >= clut.width || id.y >= clut.rows { return; }
    let bit = id.x * indexBits;
    var src = id.y * clut.pitch + (bit >> 5u);
    if indexBits == 16u && clut.pitch == 0u {
        // The 256 palette entries are followed by one native halfword
        // offset per 32-byte eDRAM run, in texture order.
        let run = (id.y * clut.width + id.x) >> 4u;
        src = (clut.colors[256u + run] + (id.x & 15u)) >> 1u;
    }
    let word = restorePixels[clut.offset + src];
    let index = (word >> (bit & 31u)) & (0xffffffffu >> (32u - indexBits));
    let colorIndex = (index >> clut.shift) & 255u;
    textureStore(restoreColor, vec2u(clut.x + id.x, clut.firstRow + id.y), unpack4x8unorm(clut.colors[colorIndex]));
}

override restoreScale: u32;

// Four native pixels per invocation. Both halves of the translated depth
// bank are already in display order in the original pack() snapshot.
@compute @workgroup_size(8, 8)
fn applyDepthMask(@builtin(global_invocation_id) id: vec3u) {
    let first = id.y * 512u + id.x * 4u;
    var alpha: array<u32, 4>;
    for (var i = 0u; i < 4u; i++) {
        let word = restorePixels[first + i];
        if id.x >= 120u {
            pixels[first + i] = word;
        } else {
            let z = restorePixels[clut.offset + first + i];
            alpha[i] = clut.colors[(z >> clut.shift) & 255u];
            pixels[first + i] = (word & 0xffffffu) | (alpha[i] << 24u);
        }
    }
    if id.x >= 120u { return; }
    // Expand only stencil. Retain the original high-resolution RGB and
    // leave the 32 columns of scaled padding completely untouched.
    for (var x = 0u; x < restoreScale; x++) {
        var value = 0u;
        for (var i = 0u; i < 4u; i++) {
            value |= alpha[(4u * x + i) / restoreScale] << (8u * i);
        }
        for (var y = 0u; y < restoreScale; y++) {
            let row = (id.y * restoreScale + y) * 128u * restoreScale;
            restoreStencil[row + id.x * restoreScale + x] = value;
        }
    }
}

override decodeFormat: u32;
override rgbaSource: bool = false;
@compute @workgroup_size(8, 8)
fn decode16(@builtin(global_invocation_id) id: vec3u) {
    // RGBA8888 aliases already contain two native words per RGBA pixel.
    // For 16-bit surfaces the raw words follow the RGBA and depth planes.
    let index = id.y * select(256u, 512u, rgbaSource) + id.x;
    let base = select(arrayLength(&restorePixels) * 8u / ${snapshotBytesPerPixel}u, 0u, rgbaSource);
    let word = restorePixels[base + index];
    pixels[2u * index] = expand16(word, decodeFormat);
    pixels[2u * index + 1u] = expand16(word >> 16u, decodeFormat);
}

// A physical texture sees one or two depth samples per texel in eDRAM
// order. Match Memory.mapVramAddress for mirror 3 at the captured width.
override depthTranslation: u32 = 0x400u;
override linearDepth: bool = false;
@compute @workgroup_size(8, 8)
fn decodeDepth(@builtin(global_invocation_id) id: vec3u, @builtin(num_workgroups) groups: vec3u) {
    // Each workgroup covers 16 depth samples per row. Only the snapshot
    // has a fixed 512-sample pitch. VRAM rows use the guest depth stride.
    let index = id.y * (groups.x * 8u) + id.x;
    let z = arrayLength(&restorePixels) * 4u / ${snapshotBytesPerPixel}u + id.y * 512u + 2u * id.x;
    let address = 4u * index;
    var physical = address;
    if !linearDepth {
        let mask = depthTranslation - 32u;
        let bank = address & mask;
        let rotated = ((bank << 1u) | (bank >> (firstLeadingBit(depthTranslation) - 6u))) & mask;
        physical = ((address & ~mask) | rotated) ^ ((depthTranslation << 3u) | 0x40u);
    }
    if decodeFormat == ${PixelFormat.RGBA_8888}u {
        pixels[physical / 4u] = restorePixels[z] | (restorePixels[z + 1u] << 16u);
    } else {
        pixels[physical / 2u] = expand16(restorePixels[z], decodeFormat);
        pixels[physical / 2u + 1u] = expand16(restorePixels[z + 1u], decodeFormat);
    }
}

@compute @workgroup_size(8, 8)
fn restoreRGBA(@builtin(global_invocation_id) id: vec3u) {
    let size = textureDimensions(restoreColor);
    let x = id.x * 4u;
    if x >= rect.width * restoreScale || id.y >= rect.height { return; }
    let row = (id.y / restoreScale) * rect.width;
    let dst = rect.origin + vec2u(x, id.y);
    var stencil = 0u;
    for (var lane = 0u; lane < 4u; lane++) {
        let index = row + (x + lane) / restoreScale;
        var pixel: u32;
        if rect.format == ${PixelFormat.RGBA_8888}u {
            pixel = restorePixels[index];
        } else {
            let word = restorePixels[index / 2u] >> ((index & 1u) * 16u);
            pixel = expand16(word, rect.format);
        }
        // Full-width native RGBA uses a single buffer-to-texture copy.
        if rect.stencilOnly == 0u && (rect.format != ${PixelFormat.RGBA_8888}u || restoreScale > 1u || rect.width != size.x) {
            textureStore(restoreColor, dst + vec2u(lane, 0), unpack4x8unorm(pixel));
        }
        stencil |= (pixel >> 24u) << (lane * 8u);
    }
    if rect.format != ${PixelFormat.RGBA_5650}u {
        restoreStencil[(dst.y * size.x + dst.x) / 4u] = stencil;
    }
}

@vertex fn corner(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
    return vec4f(f32((i << 1u) & 2u) * 2.0 - 1.0, f32(i & 2u) * 2.0 - 1.0, 0, 1);
}
@fragment fn stencilAlpha(@builtin(position) coord: vec4f) -> @location(0) vec4f {
    return vec4f(0, 0, 0, f32(textureLoad(stencil, vec2i(coord.xy), 0).x) / 255.0);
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
    private depthSurface: DepthSurface;
    // The color surface's backing contains the current stencil.
    private stencilRestored = false;
    private readonly spareDepths: DepthSurface[] = [];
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
    private readonly restoreRGBA?: GPUComputePipeline;
    private readonly decode565?: GPUComputePipeline;
    private readonly decode16: GPUComputePipeline[] = [];
    private readonly decodeDepth?: GPUComputePipeline[];
    private readonly decodeLinearDepth: GPUComputePipeline[] = [];
    private readonly clutPipelines: GPUComputePipeline[] = [];
    private stripReadback?: GPUBuffer;
    private transferReadback?: GPUBuffer;
    private readonly webKit = isWebKit();
    private bulkColorReadback?: GPUBuffer;
    private recentTransferRead?: {widthBytes: number; height: number; frame: number};
    private readonly recentNativeColorReads = new Map<number, number>();
    private readonly nativeColorReadbacks: GPUBuffer[] = [];
    private readonly snapshotReadbacks: GPUBuffer[] = [];
    private readonly recentRgbaReads = new Map<number, {frame: number; endRow: number; hits: number}>();
    private stagedNativeColor?: GPUBuffer;
    private pitchedColorReadback?: GPUBuffer;
    private pitchedDownload?: {transfer: VramTransfer; frame: number; ready: boolean};
    private requestedPitchedDownload?: {transfer: VramTransfer; frame: number};
    private depthMask?: {pipeline: GPUComputePipeline; buffer: GPUBuffer; data: Uint32Array<ArrayBuffer>};
    private readonly depthWrites = new Map<VramWrite, DepthWrite>();
    private decodedPipeline?: GPUComputePipeline;
    private decodedPixels?: GPUBuffer;
    private decodedSource?: FramebufferSnapshot;
    private colorRestore?: ColorRestoreBuffers;
    private earlyColorRestore?: ColorRestoreBuffers;
    private readonly restoreRowData = new Uint32Array(8);
    private readonly resolve?: GPURenderPipeline;
    private readonly transferModule: GPUShaderModule;
    private stencilAlpha?: GPURenderPipeline;
    private readonly scratch: ColorSurface;
    private readonly surfaces = new Map<string, ColorSurface>();
    private readonly displayAddresses: number[] = [];
    private readonly colorWrites = new Map<VramWrite, ColorWrite>();
    private recentColorProbe?: {address: number; row: number};
    private transfers?: Map<VramWrite, {snapshot: FramebufferSnapshot; offset: number; packed16?: SnapshotRows['packed16']}>;
    private readonly residentTextures = new WeakMap<FramebufferSnapshot, Map<string, ResidentFramebufferTexture>>();
    private surface: ColorSurface;
    private reloadColor = false;
    private readonly uploadPixels = new Uint32Array(drawWidth * drawHeight);
    private uploadStencil?: Uint8Array;
    private uploadColor?: Uint32Array;
    private target?: ColorTarget;
    private presented?: ColorSurface;
    filter?: PresentationFilter;
    private depthOffset = 0;
    private depthStride = 0;
    depthClear?: {left: number; top: number; right: number; bottom: number; value: number};
    smallDepth?: SmallDepthBuffer;
    private depthTransferLayout?: DepthTransferLayout;
    private depthDrawCount = 0;
    private endDepthRow = 0;
    private endDepthColumn = 0;
    private firstColorRow: number;
    private endColorRow = 0;
    private endColorColumn = 0;
    private endPaddingRow = 0;
    private validColorRows?: {first: number; end: number};
    private lastPixels?: Uint32Array;
    private stagedSnapshot?: FramebufferSnapshot;
    private stagedNoWrites = false;
    private disposed = false;
    allowLazyReadback = true;
    allowEarlyColorRestore = false;
    allowDeferredStencil = false;
    colorRevision = 0;

    constructor(private device: GPUDevice, private context: GPUCanvasContext, private memory: Memory,
                private stats: GpuStats, readonly ratio: number, supersample: boolean, private lazyReadback?: LazyFramebufferReadback,
                readonly capacity = drawHeight) {
        this.firstColorRow = capacity;
        this.width = drawWidth * ratio;
        this.height = capacity * ratio;
        const size = [this.width, this.height];
        const usage = GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST;
        this.depthSurface = this.createDepthSurface();
        this.previousColor = device.createTexture({size, format: 'rgba8unorm', usage});
        this.previousDepth = device.createTexture({size, format: depthFormat, usage});
        this.packed = device.createBuffer({size: drawWidth * this.capacity * snapshotBytesPerPixel,
            usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC});
        this.mapped = device.createBuffer({size: drawWidth * this.capacity * 8, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ});
        this.packRows = device.createBuffer({size: this.packRowData.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST});
        stats.webgpuBufferCount += 3;
        const module = this.transferModule = device.createShaderModule({code: transferShader});
        this.pack = device.createComputePipeline({layout: 'auto', compute: {module, entryPoint: 'pack'}});
        if (lazyReadback && Number.isInteger(ratio)) {
            const decode = (decodeFormat: PixelFormat, rgbaSource = 0) => device.createComputePipeline({
                layout: 'auto', compute: {module, entryPoint: 'decode16', constants: {decodeFormat, rgbaSource}},
            });
            this.decode565 = decode(PixelFormat.RGBA_5650, 1);
            this.decodeDepth = [];
            for (const format of [PixelFormat.RGBA_5650, PixelFormat.RGBA_5551, PixelFormat.RGBA_4444, PixelFormat.RGBA_8888]) {
                if (format !== PixelFormat.RGBA_8888) this.decode16[format] = decode(format);
                this.decodeDepth[format] = device.createComputePipeline({layout: 'auto',
                    compute: {module, entryPoint: 'decodeDepth', constants: {decodeFormat: format}}});
            }
            this.restoreRGBA = device.createComputePipeline({layout: 'auto',
                compute: {module, entryPoint: 'restoreRGBA', constants: {restoreScale: ratio}}});
        }
        if (supersample) {
            this.resolve = device.createRenderPipeline({layout: 'auto', vertex: {module, entryPoint: 'corner'},
                fragment: {module, entryPoint: 'resolve', targets: [{format: 'rgba8unorm'}]}});
        }
        this.surface = this.scratch = this.createColorSurface();
        this.pass = {
            label: 'GE geometry',
            colorAttachments: [this.surface.attachment],
            depthStencilAttachment: {view: this.depthSurface.view, depthLoadOp: 'load', depthStoreOp: 'store',
                stencilLoadOp: 'load', stencilStoreOp: 'store'},
        };
        const encoder = device.createCommandEncoder();
        encoder.beginRenderPass({...this.pass, depthStencilAttachment: {...this.pass.depthStencilAttachment!,
            depthLoadOp: 'clear', depthClearValue: 1}}).end();
        device.queue.submit([encoder.finish()]);
    }

    get color() { return this.surface.color; }
    get depth() { return this.depthSurface.texture; }
    get stencilLoadPending() { return !!this.depthSurface.deferredStencil; }

    ensureStencil(encoder: GPUCommandEncoder) {
        const owner = this.depthSurface.deferredStencil;
        if (!owner?.stencil) return;
        this.depthSurface.deferredStencil = undefined;
        encoder.copyBufferToTexture({buffer: owner.stencil, bytesPerRow: this.width},
            {texture: this.depth, aspect: 'stencil-only'}, [this.width,this.height]);
    }

    // Seed native destination alpha once per draw. The GE still reads and
    // writes the stencil attachment for tests and VRAM transfers.
    copyStencilToAlpha(encoder: GPUCommandEncoder, rect: Rect) {
        this.ensureStencil(encoder);
        const module = this.transferModule;
        const pipeline = this.stencilAlpha ??= this.device.createRenderPipeline({
            layout: 'auto', vertex: {module, entryPoint: 'corner'},
            fragment: {module, entryPoint: 'stencilAlpha', targets: [{format: 'rgba8unorm', writeMask: 8}]},
        });
        const group = this.depthSurface.alphaGroup ??= this.device.createBindGroup({
            layout: pipeline.getBindGroupLayout(0), entries: [{binding: 2, resource: this.depthSurface.stencilView}],
        });
        const pass = encoder.beginRenderPass({colorAttachments: [this.surface.attachment]});
        pass.setPipeline(pipeline);
        pass.setBindGroup(0, group);
        pass.setScissorRect(rect.x, rect.y, rect.width, rect.height);
        pass.draw(3);
        pass.end();
    }

    private createDepthSurface(): DepthSurface {
        const texture = this.device.createTexture({size: [this.width, this.height], format: depthFormat,
            usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST |
                GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC});
        return {offset: 0, stride: 0, texture, view: texture.createView(),
            depthView: texture.createView({aspect: 'depth-only'}), stencilView: texture.createView({aspect: 'stencil-only'})};
    }

    private changesDepth(state: GpuState, writesDepth: boolean) {
        const depth = state.depthTest;
        return (writesDepth || (!state.clearing && depth.enabled)) && !!depth.bufferStride &&
            (this.depthSurface.offset !== (depth.bufferOffset & (Memory.EDRAM_SIZE - 16)) ||
                this.depthSurface.stride !== depth.bufferStride);
    }

    // The host stencil aspect can keep the latest PSP alpha while its depth
    // plane is idle. Save it only when the two attachments part ways.
    private saveStencil(plane: DepthSurface, encoder?: GPUCommandEncoder, staging = false) {
        const owner = plane.pendingStencil;
        if (!owner?.stencil) return;
        plane.pendingStencil = undefined;
        const {target, write} = owner;
        // A 16-bit target reloads its alpha from VRAM after an alias has
        // overwritten any part of the old snapshot. Its scaled backup is stale.
        if (!staging && target?.bytes === 2 && write?.pending.overwritten?.length) return;
        // A CPU restore uses queue.writeTexture before the draw encoder is
        // submitted. In that case the backup must already be on the queue.
        const commands = encoder ?? this.device.createCommandEncoder();
        commands.copyTextureToBuffer({texture: plane.texture, aspect: 'stencil-only'},
            {buffer: owner.stencil, bytesPerRow: this.width}, [this.width, this.height]);
        if (!encoder) this.device.queue.submit([commands.finish()]);
    }

    // Keep the scene depth when a small effect clears its own depth buffer.
    // Color swaps can share depth. Stencil, on the other hand, follows color.
    private selectDepth(state: GpuState, colorChanged: boolean, encoder: GPUCommandEncoder) {
        const offset = state.depthTest.bufferOffset & (Memory.EDRAM_SIZE - 16);
        const stride = state.depthTest.bufferStride;
        const previous = this.depthSurface;
        if (!previous.stride) {
            previous.offset = offset;
            previous.stride = stride;
            return;
        }
        this.ensureStencil(encoder);
        // Keep the scene plus two effects. Some games change stride at the
        // same effect address before returning to the cleared scene buffer.
        const index = this.spareDepths.findIndex(plane => plane.offset === offset && plane.stride === stride);
        const next = index >= 0 ? this.spareDepths.splice(index, 1)[0] :
            this.spareDepths.length < 2 ? this.createDepthSurface() : this.spareDepths.shift()!;
        this.spareDepths.push(previous);
        this.depthSurface = next;
        this.pass.depthStencilAttachment!.view = next.view;
        if (next.offset !== offset || next.stride !== stride) {
            this.saveStencil(next);
            next.probes?.dispose();
            next.probes = undefined;
            next.offset = offset;
            next.stride = stride;
            encoder.beginRenderPass({colorAttachments: [], depthStencilAttachment: {...this.pass.depthStencilAttachment!,
                depthLoadOp: 'clear', depthClearValue: 1, stencilLoadOp: 'clear', stencilClearValue: 0}}).end();
        }
        const stencil = this.surface.stencil;
        if (!colorChanged) this.saveStencil(next, encoder);
        if (!colorChanged && stencil) {
            previous.pendingStencil = undefined;
            const buffer = {buffer: stencil, bytesPerRow: this.width};
            encoder.copyTextureToBuffer({texture: previous.texture, aspect: 'stencil-only'}, buffer, [this.width, this.height]);
            encoder.copyBufferToTexture(buffer, {texture: next.texture, aspect: 'stencil-only'}, [this.width, this.height]);
        }
    }

    private createColorSurface(target?: ColorTarget): ColorSurface {
        const gpuRestore = this.restoreRGBA && (target !== undefined || this.ratio > 1);
        const color = this.device.createTexture({size: [this.width,this.height], format: 'rgba8unorm',
            usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.COPY_SRC |
                GPUTextureUsage.RENDER_ATTACHMENT | (gpuRestore ? GPUTextureUsage.STORAGE_BINDING : 0)});
        const view = color.createView();
        const resolveGroup = this.resolve && this.device.createBindGroup({layout: this.resolve.getBindGroupLayout(0), entries: [
            {binding: 0, resource: view},
        ]});
        const stencil = target && PixelConverter.framebufferStencilBits(target.format) ? this.device.createBuffer({
            size: this.width * this.height, usage: GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST |
                (gpuRestore ? GPUBufferUsage.STORAGE : 0),
        }) : undefined;
        if (stencil) this.stats.webgpuBufferCount++;
        const probes = gpuRestore && target?.bytes === 4 ? new SnapshotRowProbeCache(this.device, this.stats, drawWidth, 0,
            !this.webKit && target.width > 64 && target.width <= drawWidth / 2) : undefined;
        // Offscreen effects can evict a surface between every CPU check.
        // Remember the location independently of its GPU attachments.
        if (probes && this.recentColorProbe?.address === target!.address) {
            probes.remember(this.recentColorProbe.row);
        }
        return {target, color, attachment: {view, loadOp: 'load', storeOp: 'store'}, packGroups: new Map(), resolveGroup, stencil, probes};
    }

    private packTo(buffer: GPUBuffer) {
        const groups = this.surface.packGroups;
        if (this.surface.packDepth !== this.depth) {
            groups.clear();
            this.surface.packDepth = this.depth;
        }
        let group = groups.get(buffer);
        if (!group) {
            group = this.device.createBindGroup({layout: this.pack.getBindGroupLayout(0), entries: [
                {binding: 0, resource: this.surface.attachment.view}, {binding: 1, resource: this.depthSurface.depthView},
                {binding: 2, resource: this.depthSurface.stencilView}, {binding: 3, resource: {buffer}},
                {binding: 4, resource: {buffer: this.packRows}},
            ]});
            groups.set(buffer, group);
        }
        return group;
    }

    private discardStencil(surface: ColorSurface) {
        if (this.depthSurface.pendingStencil === surface) this.depthSurface.pendingStencil = undefined;
        for (const plane of this.spareDepths) {
            if (plane.pendingStencil === surface) plane.pendingStencil = undefined;
        }
    }

    private disposeColorSurface(surface: ColorSurface) {
        if (this.presented === surface) this.presented = undefined;
        surface.probes?.dispose();
        surface.color.destroy();
        if (surface.stencil) {
            this.discardStencil(surface);
            surface.stencil.destroy();
            this.stats.webgpuBufferCount--;
        }
    }

    private latestColorSurface(address: number) {
        let latest: ColorSurface | undefined;
        for (const surface of this.surfaces.values()) {
            if (surface.target?.address === address) latest = surface;
        }
        return latest;
    }

    private selectColorSurface(target?: ColorTarget) {
        if (!target) return this.scratch;
        const key = `${target.address}/${target.format}/${target.stride}/${target.width}/${target.rows}`;
        const cached = this.surfaces.get(key);
        if (cached) {
            this.surfaces.delete(key);
            this.surfaces.set(key, cached);
            return cached;
        }
        // Effects can cycle through the render target cache within a single frame.
        // Reserve the most recent layout at each scanout address.
        const limit = (this.ratio <= 2 ? 8 : 4) + this.displayAddresses.length;
        if (this.surfaces.size >= limit) {
            const scanout = this.displayAddresses.map(address => this.latestColorSurface(address));
            for (const [oldKey, oldest] of this.surfaces) {
                if (scanout.includes(oldest) || this.depthSurface.deferredStencil === oldest) continue;
                this.surfaces.delete(oldKey);
                this.disposeColorSurface(oldest);
                break;
            }
        }
        const surface = this.createColorSurface(target);
        this.surfaces.set(key, surface);
        return surface;
    }

    invalidateColor() {
        this.colorRevision++;
        this.reloadColor = true;
        this.stencilRestored = false;
        this.depthSurface.pendingStencil = undefined;
        this.surface.write = undefined;
        this.surface.scanoutValid = false;
        this.surface.scanoutDirty = false;
    }

    private invalidateScanout(start: number, end: number, writer?: ColorSurface,
                              writePitch = 0, writtenBytes = 0) {
        for (const surface of this.surfaces.values()) {
            const target = surface.target!;
            if (surface !== writer && target.address < end && target.address + scanoutSize(target) > start) {
                // A scratch surface can occupy just the padding after the LCD.
                // Only skip invalidation for a known span on a matching pitch.
                const pitch = target.stride * target.bytes;
                if (writtenBytes && pitch === writePitch) {
                    const x = ((start - target.address) % pitch + pitch) % pitch;
                    if (x >= Math.min(target.width, lcdWidth) * target.bytes && x + writtenBytes <= pitch) continue;
                }
                surface.scanoutValid = false;
                surface.scanoutDirty = false;
            }
        }
    }

    // Keep the front buffer on the canvas while the GE draws the back buffer.
    // Present once the display latches its address, including swaps at vblank.
    presentDisplay(frame: DisplayFrameBuffer, profiler?: ShaderProfiler) {
        const address = frame.address & Memory.MASK;
        if (Memory.isVramAddress(address) && this.displayAddresses[0] !== address) {
            if (this.displayAddresses.length === 2) this.displayAddresses.pop();
            this.displayAddresses.unshift(address);
        }
        const source = this.latestColorSurface(address);
        const target = source?.target;
        if (!source || !target || target.stride !== frame.bufferWidth || target.format !== frame.pixelFormat ||
            this.memory.hasCpuVramWrites(target.address, scanoutSize(target), target.stride * target.bytes,
                Math.min(target.width, lcdWidth) * target.bytes)) return false;
        // The GE may already be drawing an effect or the next back buffer.
        // A CPU read resolves a snapshot into RAM but leaves its GPU image intact.
        if (!source.scanoutValid) {
            if (source !== this.surface || !source.scanoutDirty || target.rows < drawHeight) return false;
            this.ensureColorRows(0, this.height);
            source.scanoutValid = true;
        }
        if (source !== this.presented || source.scanoutDirty) {
            const start = profiler?.beginHostOperation();
            const encoder = this.device.createCommandEncoder();
            this.copyToDisplay(encoder, source, profiler);
            this.device.queue.submit([encoder.finish()]);
            profiler?.endHostOperation('canvas presentation submission', start);
            this.stats.presentedFrames++;
        }
        return true;
    }

    get colorStride() { return this.target?.stride ?? drawWidth; }
    get rows() { return this.target?.rows ?? drawHeight; }

    private captureDepthClut(texture: TextureState, endRow?: number) {
        const {address, rowStride, sampledWidth, sampledHeight} = texture.mipmap;
        // Mirror 3 presents the same linear order as the packed GE depth plane.
        // Only a whole, intact depth write can skip the eDRAM bank permutation.
        const mirror = Memory.EDRAM_SIZE * 3;
        const capturedRows = endRow ?? sampledHeight;
        const wrapLast = texture.wrapV === WrapMode.Repeat && capturedRows < sampledHeight;
        if (!this.decodeDepth || (address & mirror) !== mirror || rowStride !== drawWidth || sampledWidth !== drawWidth ||
            (texture.wrapV !== WrapMode.Clamp && !wrapLast)) return;
        const physical = Memory.DEFAULT_FRAME_ADDRESS + (address & (Memory.EDRAM_SIZE - 1));
        if (physical + capturedRows * rowStride * 2 > Memory.DEFAULT_FRAME_ADDRESS + Memory.EDRAM_SIZE) return;
        for (const [pending, {snapshot, base, rows}] of this.depthWrites) {
            if (pending.rowBytes !== rowStride * 2 || pending.start !== base || pending.end - base !== rows * pending.rowBytes ||
                !this.memory.hasPendingVramWrite(physical, pending)) continue;
            const end = Math.min(capturedRows, (pending.end - pending.start) / pending.rowBytes);
            const strips: SnapshotRows[] = [{snapshot, offset: drawWidth * this.capacity,
                first: 0, end, x: 0, width: sampledWidth}];
            if (end < capturedRows && capturedRows - end <= 2) {
                const margin = this.captureDepthMargin(address, end, capturedRows);
                if (margin) strips.push(margin);
            }
            return this.captureClut(texture, strips, capturedRows, wrapLast);
        }
    }

    private captureDepthColor(texture: TextureState, endRow?: number, skipWrappedRow = false) {
        const {mipmap, wrapV, pixelFormat} = texture;
        const {address, rowStride, sampledWidth, sampledHeight} = mipmap;
        const mirror = Memory.EDRAM_SIZE * 3;
        if (!this.decodeDepth || (address & mirror) !== mirror || rowStride !== drawWidth || !sampledWidth) return;
        const rows = endRow ?? sampledHeight;
        if (rows < sampledHeight && wrapV === WrapMode.Repeat && !skipWrappedRow) return;
        const base = Memory.DEFAULT_FRAME_ADDRESS + (address & (Memory.EDRAM_SIZE - 1));
        for (const [pending, depth] of this.depthWrites) {
            if (base !== depth.base || depth.stride !== rowStride || rows > depth.rows ||
                pending.writtenRowBytes !== pending.rowBytes || !this.memory.hasPendingVramWrite(base, pending)) continue;
            // Mirror 3 presents the original depth words in texture order.
            const source = {stride: depth.stride, translation: depth.translation, linear: true,
                decode: (encoder: GPUCommandEncoder, owned: GPUBuffer[]) => this.decodeDepthRows(encoder, depth, pixelFormat, true, owned)};
            return new ResidentFramebufferTexture([{snapshot: depth.snapshot, depth: source,
                offset: 0, first: 0, end: rows, x: 0, width: sampledWidth}],
                sampledWidth, sampledHeight, rowStride, pixelFormat, this.memory, address, undefined, rows);
        }
    }

    // Filtering past a depth target can reach a packed color surface. Freeze
    // the mirror permutation while the original eDRAM translation is active.
    private captureDepthMargin(address: number, first: number, end: number): SnapshotRows | undefined {
        const start = address + first * drawWidth * 2;
        if (start & 31 || !this.colorWrites.size) return;
        const runs = new Uint32Array((end - first) * drawWidth / 16);
        let low = Infinity, high = 0;
        for (let i = 0; i < runs.length; i++) {
            const physical = runs[i] = this.memory.mapVramAddress(start + i * 32);
            low = Math.min(low, physical);
            high = Math.max(high, physical + 32);
        }
        for (const {target, snapshot, pending} of this.colorWrites.values()) {
            if (target.bytes !== 2 || target.width !== target.stride || (target.stride & 15) ||
                (target.address & 31) || low < pending.start || high > pending.end) continue;
            const ranges = this.memory.pendingVramRanges(pending, low, high);
            if (ranges.length !== 1 || ranges[0].start !== low || ranges[0].end !== high) continue;
            for (let i = 0; i < runs.length; i++) {
                const sample = (runs[i] - target.address) / 2;
                runs[i] = Math.floor(sample / target.stride) * drawWidth + sample % target.stride;
            }
            return {snapshot, offset: 0, first, end, x: 0, width: drawWidth,
                packed16: {base: drawWidth * this.capacity * 8, format: target.format, runs}};
        }
    }

    private captureHalfwordClut(texture: TextureState, endRow?: number, firstRow = 0) {
        const {address, rowStride, sampledWidth, sampledHeight} = texture.mipmap;
        if (!this.restoreRGBA || !sampledWidth || !sampledHeight ||
            (address & (Memory.EDRAM_SIZE | 3))) return;
        const physical = this.memory.mapVramAddress(address);
        const pitch = rowStride * 2, fullEnd = physical + sampledHeight * pitch;
        if (fullEnd > Memory.DEFAULT_FRAME_ADDRESS + Memory.EDRAM_SIZE) return;

        // A tightly packed transfer can still reference columns of a wider
        // target. The lookup shader steps through the original 512-pixel rows.
        if (this.transfers) for (const [pending, {snapshot, offset, packed16}] of this.transfers) {
            if (packed16 && pending.rowBytes === pitch && pending.writtenRowBytes === pitch &&
                pending.end >= fullEnd && this.memory.hasPendingVramWrite(physical, pending)) {
                return this.captureClut(texture, [{snapshot, packed16, offset: offset / 2,
                    first: 0, end: sampledHeight, x: 0, width: sampledWidth}], sampledHeight);
            }
        }

        // The texture may sample only the left part of each row. Match
        // ownership by the full pitch and decode only the sampled columns.
        // A later pass can replace the interior rows and leave an earlier border.
        const rows = endRow ?? sampledHeight;
        const start = physical + firstRow * pitch, limit = physical + rows * pitch;
        const strips: SnapshotRows[] = [];
        let covered = firstRow;
        for (const {target, snapshot, pending} of this.colorWrites.values()) {
            if (target.bytes !== 2 || target.stride !== rowStride || target.width !== rowStride ||
                pending.end <= start || pending.start >= limit) continue;
            for (const range of this.memory.pendingVramRanges(pending, start, limit)) {
                const first = (range.start - physical) / pitch, end = (range.end - physical) / pitch;
                const source = (range.start - target.address) / pitch;
                if (!Number.isInteger(first) || !Number.isInteger(end) || !Number.isInteger(source)) return;
                strips.push({snapshot, offset: source * drawWidth, first, end, x: 0, width: sampledWidth,
                    packed16: {base: drawWidth * this.capacity * 8, format: target.format}});
            }
        }
        if (!strips.length) return;
        strips.sort((a, b) => a.first - b.first);
        for (const strip of strips) {
            if (strip.first !== covered) return;
            covered = strip.end;
        }
        // Only a bounded draw can extend past the target by its filter
        // margin. Freeze these rows and the wrapped tap from guest memory.
        if (covered < rows && (endRow === undefined || rows - covered > 2)) return;
        const wrapLast = !firstRow && rows < sampledHeight && texture.wrapV === WrapMode.Repeat;
        return this.captureClut(texture, strips, rows, wrapLast, firstRow);
    }

    private captureColorClut(texture: TextureState, endRow?: number, first = 0) {
        const {address, rowStride, sampledWidth, sampledHeight} = texture.mipmap;
        if (!this.restoreRGBA || !sampledWidth || sampledWidth !== rowStride || (address & Memory.EDRAM_SIZE)) return;
        // A nearest copy can read just the visible rows of a power-of-two
        // CLUT32 texture. A wrapped linear filter can also tap the last row.
        const linear = (texture.filterMinification | texture.filterMagnification) & 1;
        if (first && (linear || first < 0 || endRow === undefined || first >= endRow || endRow > sampledHeight)) return;
        const wrapFilter = texture.wrapV === WrapMode.Repeat && linear;
        const rows = wrapFilter ? sampledHeight : endRow ?? sampledHeight;
        const physical = this.memory.mapVramAddress(address);
        for (const write of this.colorWrites.values()) {
            const {target, snapshot, start, pending, firstRow, endRow: limit} = write;
            if (target.format !== PixelFormat.RGBA_8888 || target.stride !== rowStride || target.width < sampledWidth) continue;
            const y = (physical - target.address) / (rowStride * 4);
            // An exact nearest sprite may use an interior band. Keep its
            // original V coordinates while skipping untouched rows above it.
            if (!Number.isInteger(y) || y + first < firstRow || y + rows > limit ||
                !this.memory.hasPendingVramWrite(start, pending)) continue;
            // Adjacent sprites often sample the same rows with alternating
            // channel shifts. Share only while both snapshots are alive.
            const palettes = write.clutBands ??= new WeakMap();
            const {snapshot: palette, cmode} = texture.clut;
            let bands = palettes.get(palette);
            if (!bands) palettes.set(palette, bands = new Map());
            const key = `${y}:${sampledHeight}:${first}:${rows}:${cmode}:${+texture.hasAlpha}`;
            const cached = bands.get(key);
            if (cached) {
                cached.retain();
                return cached;
            }
            const source = this.captureClut(texture, [{snapshot, offset: (y + first) * drawWidth,
                first, end: rows, x: 0, width: sampledWidth}], rows, false, first, () => bands.delete(key));
            bands.set(key, source);
            return source;
        }

        // A 16-bit pass can replace just the first columns of an 8888
        // surface. Use the original packed words for each complete strip.
        const pitch = rowStride * 4, limit = physical + sampledHeight * pitch;
        const strips: SnapshotRows[] = [];
        let covered = 0;
        for (const {target, snapshot, pending} of this.colorWrites.values()) {
            if (target.stride * target.bytes !== pitch || pending.end <= physical || pending.start >= limit) continue;
            const ranges = this.memory.pendingVramRanges(pending, physical, limit);
            if (ranges.length !== sampledHeight) continue;
            const {start, end} = ranges[0];
            const x = (start - physical) / 4, width = (end - start) / 4;
            if (!Number.isInteger(x) || !Number.isInteger(width) || x + width > sampledWidth ||
                ranges.some((row, i) => row.start !== start + i * pitch || row.end !== end + i * pitch)) continue;
            const delta = start - target.address;
            const column = delta % pitch / target.bytes;
            if (delta < 0 || delta % 4 || column + width * 4 / target.bytes > target.width) continue;
            const offset = Math.floor(delta / pitch) * drawWidth + column;
            const packed16 = target.bytes === 2 ? {base: drawWidth * this.capacity * 8, format: target.format} : undefined;
            strips.push({snapshot, offset, first: 0, end: sampledHeight, x, width, packed16});
            covered += width;
        }
        // Surviving VRAM ranges are disjoint. Never fill gaps from stale pixels.
        if (covered === sampledWidth) return this.captureClut(texture, strips, sampledHeight);
    }

    // Each native framebuffer word supplies four byte indices. A single-row lookup
    // can use a different byte pitch from the underlying framebuffer.
    private captureByteClut(texture: TextureState, end?: number) {
        const {address, rowStride, sampledWidth, sampledHeight} = texture.mipmap;
        if (!this.restoreRGBA || !sampledWidth || (address & (Memory.EDRAM_SIZE | 3))) return;
        const physical = this.memory.mapVramAddress(address);
        const rows = end ?? sampledHeight;
        for (const {target, snapshot, start, pending, firstRow, endRow} of this.colorWrites.values()) {
            const pitch = target.stride * target.bytes;
            if (physical < start || (rows > 1 && rowStride !== pitch)) continue;
            const delta = physical - target.address;
            const y = Math.floor(delta / pitch), column = delta % pitch;
            if (column % 4 || y < firstRow || y + rows > endRow ||
                column + sampledWidth > target.width * target.bytes) continue;
            if (!this.memory.hasPendingVramWrite(start, pending)) {
                // A transfer can replace a different rectangle in the same snapshot.
                const end = physical + sampledWidth;
                if (rows !== 1 || !this.memory.pendingVramRanges(pending, physical, end)
                    .some(range => range.start === physical && range.end === end)) continue;
            }
            const packed16 = target.bytes === 2 ? {base: drawWidth * this.capacity * 8, format: target.format} : undefined;
            return this.captureClut(texture, [{snapshot, packed16, offset: y * drawWidth + column / target.bytes,
                first: 0, end: rows, x: 0, width: sampledWidth}], rows);
        }
    }

    private captureClut(texture: TextureState, strips: SnapshotRows[], capturedRows: number, wrapLast = false, firstRow = 0,
                        dispose?: () => void) {
        const {address, rowStride, sampledWidth, sampledHeight} = texture.mipmap;
        const {pixelFormat, snapshot: bytes, shift, mask, indexOffset} = texture.clut;
        const palette = PixelConverter.decode(pixelFormat, bytes, new Uint32Array(bytes.length / PixelConverter.getSizeInBytes(pixelFormat, 1)),
            texture.hasAlpha);
        const colors = new Uint32Array(256);
        for (let i = 0; i < colors.length; i++) colors[i] = palette[(i & mask) | indexOffset];
        for (const strip of strips) {
            // Depth samples occupy a whole host word. Their filter margin
            // can come from packed halfwords with the very same palette.
            const packedBytes = texture.pixelFormat === PixelFormat.PALETTE_T8 ? 1 :
                texture.pixelFormat === PixelFormat.PALETTE_T16 && strip.packed16 ? 2 : 0;
            const pipeline = this.clutPipelines[packedBytes] ??= this.device.createComputePipeline({layout: 'auto',
                compute: {module: this.transferModule, entryPoint: 'applyClut', constants: {indexBits: (packedBytes || 4) * 8}}});
            strip.clut = {pipeline, colors, shift};
        }
        return new ResidentFramebufferTexture(strips, sampledWidth, sampledHeight, rowStride, texture.pixelFormat,
            this.memory, address, dispose, capturedRows, wrapLast, firstRow);
    }

    // A queued batch owns a native snapshot. Use the higher-resolution
    // attachment only while it still represents that exact snapshot.
    displayCopyView(address: number, texture: ResidentFramebufferTexture) {
        const page = this.latestColorSurface(this.memory.mapVramAddress(address));
        const write = page?.write;
        if (!page || page === this.surface || !page.scanoutValid || !write ||
            write.target.format !== PixelFormat.RGBA_8888 || write.target.stride !== drawWidth ||
            !texture.coversDisplay(write.snapshot) || !this.memory.hasPendingVramWrite(write.start, write.pending)) return;
        return page.attachment.view as GPUTextureView;
    }

    captureTexture(texture: TextureState, endRow?: number, skipWrappedRow = false, firstRow?: number) {
        const format = texture.pixelFormat;
        const mip = texture.mipmap;
        if (texture.swizzled || texture.mipmapMaxLevel || !Memory.isVramAddress(mip.address)) return;
        if (format === PixelFormat.PALETTE_T8) return this.captureByteClut(texture, endRow);
        if (format === PixelFormat.PALETTE_T16) {
            if (mip.address & Memory.EDRAM_SIZE) return this.captureDepthClut(texture, endRow);
            // Only a bounded sprite band supplies both edges of the CLUT16 lookup.
            return this.captureHalfwordClut(texture, firstRow === undefined ? undefined : endRow, firstRow);
        }
        if (format === PixelFormat.PALETTE_T32) return this.captureColorClut(texture, endRow, firstRow);
        if (format > PixelFormat.RGBA_8888) return;
        if (mip.address & Memory.EDRAM_SIZE) {
            if (format === PixelFormat.RGBA_5650) return this.captureDepthColor(texture, endRow, skipWrappedRow);
            return;
        }
        const address = this.memory.mapVramAddress(mip.address);
        const {rowStride: stride, sampledWidth: width, sampledHeight: height} = mip;
        const capturedRows = endRow ?? height;
        const bytes = PixelConverter.getSizeInBytes(format, 1);
        const endAddress = address + ((capturedRows - 1) * stride + width) * bytes;
        const wrapLast = !skipWrappedRow && capturedRows < height && texture.wrapV === WrapMode.Repeat;
        if (!width || (address & (bytes - 1)) || endAddress > Memory.DEFAULT_FRAME_ADDRESS + Memory.EDRAM_SIZE) return;
        const ranges: SnapshotRows[] = [];
        for (const write of this.colorWrites.values()) {
            const {target} = write;
            if (target.bytes !== bytes || target.stride !== stride) continue;
            const delta = (address - target.address) / bytes;
            const y = Math.floor(delta / stride), x = delta - y * stride;
            const first = Math.max(0, write.firstRow - y), end = Math.min(capturedRows, write.endRow - y);
            if (first >= end || x + width > target.width) continue;
            // Each resident row can be decoded from its original native words
            // even when other rows of the texture have a different owner.
            const reinterpret = target.format !== format ? this.reinterpretColor(write, format) : undefined;
            if (target.format !== format && !reinterpret) continue;
            if (this.memory.hasPendingVramWrite(write.start, write.pending)) {
                const offset = (y + first) * drawWidth + x;
                ranges.push({snapshot: write.snapshot, offset, first, end, x: 0, width, reinterpret});
            } else {
                // Only the visible columns have to survive an overlapping
                // write. A complete last row need not include its padding.
                // Leave rows split inside the sampled span to captureGap.
                const pitch = stride * bytes;
                for (const range of this.memory.pendingVramRanges(write.pending, address, endAddress)) {
                    const start = Math.ceil((range.start - address) / pitch);
                    const stop = Math.floor((range.end - address - width * bytes) / pitch) + 1;
                    if (start >= stop) continue;
                    ranges.push({snapshot: write.snapshot, offset: (y + start) * drawWidth + x, first: start, end: stop, x: 0, width,
                        reinterpret});
                }
            }
        }
        if (!ranges.length && this.transfers && !wrapLast && width <= stride) {
            // Same-format copies can sample the expanded color plane directly.
            // The transfer offset is in guest bytes, the snapshot in RGBA pixels.
            const pitch = stride * bytes;
            for (const [pending, {snapshot, offset, packed16}] of this.transfers) {
                if ((packed16?.format ?? PixelFormat.RGBA_8888) !== format || pending.rowBytes !== pitch ||
                    !pending.writtenRowBytes || pending.writtenRowBytes > pitch || pending.writtenRowBytes % bytes ||
                    offset % bytes || !this.memory.hasPendingVramWrite(address, pending)) continue;
                const end = Math.min(capturedRows, Math.ceil((pending.end - address) / pitch));
                const columns = Math.min(width, pending.writtenRowBytes / bytes);
                return new ResidentFramebufferTexture([{snapshot, offset: offset / bytes, first: 0, end, x: 0, width: columns}],
                    width, height, stride, format, this.memory, address, undefined, capturedRows);
            }
        }
        if (!ranges.length && stride > width) {
            this.captureTextureStrips(ranges, address, stride, format, bytes, width, capturedRows);
        }
        if (!ranges.length && this.decodeDepth && width <= stride && stride % 64 === 0 && !wrapLast) {
            // A narrow window can start in the last columns of a wide depth
            // plane. Only the sampled pixels of the final row must fit.
            for (const [pending, depth] of this.depthWrites) {
                if (pending.writtenRowBytes !== pending.rowBytes || address < pending.start || endAddress > pending.end ||
                    !this.memory.hasPendingVramWrite(pending.start, pending)) continue;
                const source = {stride: depth.stride, translation: depth.translation,
                    decode: (encoder: GPUCommandEncoder, owned: GPUBuffer[]) => this.decodeDepthRows(encoder, depth, format, false, owned)};
                return new ResidentFramebufferTexture([{snapshot: depth.snapshot, depth: source,
                    offset: (address - depth.base) / bytes, first: 0, end: capturedRows, x: 0, width}],
                    width, height, stride, format, this.memory, mip.address, undefined, capturedRows);
            }
        }
        if (!ranges.length) return;
        if (!wrapLast && ranges.length === 1 && ranges[0].first === 0 && ranges[0].end === capturedRows) {
            const {snapshot, offset} = ranges[0];
            let textures = this.residentTextures.get(snapshot);
            if (!textures) this.residentTextures.set(snapshot, textures = new Map());
            const key = `${format}:${offset}:${width}:${height}:${capturedRows}`;
            const cached = textures.get(key);
            if (cached) {
                cached.retain();
                return cached;
            }
            const source = new ResidentFramebufferTexture(ranges, width, height, stride, format, this.memory, address,
                () => textures.delete(key), capturedRows);
            textures.set(key, source);
            return source;
        }
        // A texture may include padding above a scissored draw or cross into the
        // next framebuffer. Only fetch the rows that have no matching GPU source.
        this.captureBackingRows(ranges, address, stride, format, bytes, width, capturedRows);
        ranges.sort((a, b) => a.first - b.first);
        if (this.decode565 && format === PixelFormat.RGBA_5650 && stride === drawWidth * 2) {
            this.capturePackedRows(ranges, address, width, capturedRows);
        }
        // The bilinear margin below an image can land in a neighbouring
        // packed page. Collect its subrows before reading the holes from RAM.
        let filterStart = capturedRows;
        if (format === PixelFormat.RGBA_8888 && capturedRows < height) {
            const last = ranges.reduce((end, part) => Math.max(end, part.end), 0);
            if (capturedRows - last <= 2) {
                filterStart = last;
                for (let row = last; row < capturedRows; row++) {
                    this.captureFilterRow(ranges, mip.address, stride, format, bytes, width, row);
                }
            }
        }
        if (wrapLast) this.captureFilterRow(ranges, mip.address, stride, format, bytes, width, height - 1);
        return new ResidentFramebufferTexture(ranges, width, height, stride, format, this.memory, mip.address, undefined,
            capturedRows, wrapLast, 0, filterStart);
    }

    private reinterpretColor({target, snapshot, endRow}: ColorWrite, format: PixelFormat) {
        const pipeline = this.decode16[format];
        if (!pipeline) return;
        return {format: target.format, decode: (encoder: GPUCommandEncoder, owned: GPUBuffer[]) =>
            this.decodePackedRows(encoder, snapshot, endRow, pipeline, Math.ceil(target.width / 2), owned)};
    }

    // A texture can span differently pitched color passes and the surviving parts of a
    // translated depth bank. Split at both guest and source row boundaries.
    private captureBackingRows(ranges: SnapshotRows[], address: number, stride: number, format: PixelFormat,
                               bytes: number, width: number, height: number) {
        const pitch = stride * bytes, limit = address + height * pitch;
        let splitRows: Map<number, SnapshotRows[]> | undefined;
        const add = (part: SnapshotRows) => {
            // Multi-row strips always come from a run of complete rows.
            if ((part.x === 0 && part.width === width) || part.end > part.first + 1) {
                ranges.push(part);
            } else {
                splitRows ??= new Map();
                let parts = splitRows.get(part.first);
                if (!parts) splitRows.set(part.first, parts = []);
                parts.push(part);
            }
        };
        if (stride === width) for (const write of this.colorWrites.values()) {
            const {target, snapshot, pending} = write;
            if (target.width !== target.stride || pending.end <= address || pending.start >= limit) continue;
            const alignedRows = target.bytes === bytes && target.stride === width && (address - target.address) % pitch === 0;
            // captureTexture already collected whole aligned rows. Shifted
            // targets can contribute the tail and head of a source row.
            if (alignedRows && !pending.overwritten) continue;
            const rowBytes = target.stride * target.bytes, rows = pitch / rowBytes;
            const reinterpret = target.bytes === bytes && target.format !== format ? this.reinterpretColor(write, format) : undefined;
            if (pitch < rowBytes) {
                // Several texture rows fit inside one older render target row.
                // Stop each copy at the snapshot's padding.
                if (rowBytes % pitch || (address - target.address) % pitch || width % 64) continue;
                const rgbaWords = format === PixelFormat.RGBA_5650 && target.format === PixelFormat.RGBA_8888 && this.decode565;
                if (!rgbaWords && (target.bytes !== bytes || (target.format !== format && !reinterpret))) continue;
                // Each RGBA8888 pixel supplies two consecutive native RGB565 words.
                const decodeWords = rgbaWords ? (encoder: GPUCommandEncoder, owned: GPUBuffer[]) =>
                    this.decodePackedRows(encoder, snapshot, write.endRow, rgbaWords, target.width, owned) : undefined;
                const sourceWidth = rowBytes / bytes;
                const sourcePitch = rgbaWords ? drawWidth * 2 : drawWidth;
                for (const range of this.memory.pendingVramRanges(pending, address, limit)) {
                    let left = decodeWords ? Math.ceil((range.start - address) / bytes) : Math.ceil((range.start - address) / pitch) * width;
                    const right = decodeWords ? Math.floor((range.end - address) / bytes) : Math.floor((range.end - address) / pitch) * width;
                    while (left < right) {
                        const first = Math.floor(left / width), x = left % width;
                        const pixel = (address - target.address) / bytes + left;
                        const column = pixel % sourceWidth;
                        const offset = Math.floor(pixel / sourceWidth) * sourcePitch + column;
                        if (x || right - left < width) {
                            const count = Math.min(width - x, right - left);
                            add({snapshot, offset, first, end: first + 1, x, width: count, decodeWords, fillMemoryGaps: true});
                            left += count;
                            continue;
                        }
                        const rows = Math.min(Math.floor((right - left) / width), (sourceWidth - column) / width);
                        const end = first + rows;
                        add({snapshot, offset, first, end, sourceStride: width, x: 0, width, reinterpret, decodeWords});
                        left += rows * width;
                    }
                }
                continue;
            }
            if ((target.format !== format && format !== PixelFormat.RGBA_8888 && !reinterpret) ||
                !Number.isInteger(rows) || rows > 16 || (address - target.address) % bytes) continue;
            const packed16 = target.bytes === bytes ? undefined : {base: drawWidth * this.capacity * 8, format: target.format};
            const stripWidth = rowBytes / bytes;
            if (!Number.isInteger(stripWidth)) continue;
            for (const range of this.memory.pendingVramRanges(pending, address, limit)) {
                let left = Math.ceil((range.start - address) / bytes);
                const right = Math.floor((range.end - address) / bytes);
                while (left < right) {
                    if (alignedRows && !(left % width) && right - left >= width) {
                        left += Math.floor((right - left) / width) * width;
                        continue;
                    }
                    const first = Math.floor(left / width);
                    // All complete rows use the same strips. A shifted pass
                    // can put the tail and head of a source row at opposite edges.
                    const end = left % width ? first + 1 : Math.max(first + 1, Math.floor(right / width));
                    const stop = Math.min(right, (first + 1) * width);
                    for (let i = left; i < stop;) {
                        const pixel = (address - target.address) / bytes + i;
                        const column = pixel % stripWidth;
                        const offset = Math.floor(pixel / stripWidth) * drawWidth + column * bytes / target.bytes;
                        const count = Math.min(stop - i, stripWidth - column);
                        add({snapshot, packed16, offset, first, end, sourceStride: rows * drawWidth, x: i % width, width: count,
                            reinterpret});
                        i += count;
                    }
                    left = end * width;
                }
            }
        }
        if (this.decodeDepth && width <= stride) for (const [pending, depth] of this.depthWrites) {
            if (pending.end <= address || pending.start >= limit || (address - depth.base) % bytes) continue;
            const source = {stride: depth.stride, translation: depth.translation,
                decode: (encoder: GPUCommandEncoder, owned: GPUBuffer[]) => this.decodeDepthRows(encoder, depth, format, false, owned)};
            for (const range of this.memory.pendingVramRanges(pending, address, limit)) {
                const left = Math.ceil((range.start - address) / bytes);
                const right = Math.floor((range.end - address) / bytes);
                for (let i = left; i < right;) {
                    const first = Math.floor(i / stride), x = i % stride;
                    const end = x ? first + 1 : Math.max(first + 1, Math.floor((right - width) / stride) + 1);
                    const count = Math.min(width - x, right - i);
                    // Bound the individual copies needed for unaligned pitches.
                    if (count > 0 && (stride % 64 === 0 || end - first <= 32)) {
                        add({snapshot: depth.snapshot, depth: source, offset: (address - depth.base) / bytes + i,
                            first, end, x, width: count});
                    }
                    i = end * stride;
                }
            }
        }
        // Ownership ranges are disjoint. Other split rows still use the
        // whole-row fallback unless the snapshots cover every texel.
        if (splitRows) for (const parts of splitRows.values()) {
            // Avoid issuing a copy for every pixel of a heavily fragmented row.
            const fillGaps = parts.some(part => part.fillMemoryGaps);
            if (fillGaps ? parts.length <= 8 : parts.reduce((sum, part) => sum + part.width, 0) === width) ranges.push(...parts);
        }
    }

    // A wrapped or clamped filter tap may land in a different framebuffer.
    private captureFilterRow(ranges: SnapshotRows[], address: number, stride: number, format: PixelFormat,
                              bytes: number, width: number, row: number) {
        const parts: SnapshotRows[] = [];
        runs: for (let x = 0; x < width;) {
            const start = address + (row * stride + x) * bytes;
            const count = this.memory.vramContiguousBytes(start, (width - x) * bytes) / bytes;
            const physical = this.memory.mapVramAddress(start);
            for (const {target, snapshot, pending, firstRow, endRow} of this.colorWrites.values()) {
                if (target.format !== format) continue;
                const delta = (physical - target.address) / bytes;
                const y = Math.floor(delta / target.stride), column = delta - y * target.stride;
                if (y < firstRow || y >= endRow || column >= target.width) continue;
                // A contiguous filter tap can span several narrow target rows.
                // Recheck the owner at each row boundary or overlapping write.
                let run = Math.min(count, target.width - column);
                if (!this.memory.hasPendingVramWrite(pending.start, pending)) {
                    const [owned] = this.memory.pendingVramRanges(pending, physical, physical + run * bytes);
                    if (owned?.start !== physical) continue;
                    run = Math.floor((owned.end - physical) / bytes);
                    if (!run) continue;
                }
                parts.push({snapshot, offset: y * drawWidth + column, first: row, end: row + 1, x, width: run});
                x += run;
                continue runs;
            }
            // A contiguous 32-bit filter row can straddle narrow 16-bit
            // targets. Capture aligned native words and read just the holes.
            if (x || count !== width || format !== PixelFormat.RGBA_8888) return;
            for (const {target, snapshot, pending} of this.colorWrites.values()) {
                if (target.bytes !== 2 || target.stride !== stride * 2) continue;
                for (const range of this.memory.pendingVramRanges(pending, physical, physical + width * bytes)) {
                    const left = (range.start - physical) / bytes, length = (range.end - range.start) / bytes;
                    const delta = (range.start - target.address) / 2;
                    if (!Number.isInteger(left) || !Number.isInteger(length) || delta % 2 ||
                        delta % target.stride + length * 2 > target.width) continue;
                    const offset = Math.floor(delta / target.stride) * drawWidth + delta % target.stride;
                    parts.push({snapshot, offset, first: row, end: row + 1, x: left, width: length,
                        packed16: {base: drawWidth * this.capacity * 8, format: target.format}});
                }
            }
            parts.sort((a, b) => a.x - b.x);
            break;
        }
        ranges.push(...parts);
    }

    // At the same byte pitch an RGBA8888 row contains twice as many RGB565
    // pixels. Only reuse the parts still owned by the original VRAM write.
    private capturePackedRows(ranges: SnapshotRows[], address: number, width: number, height: number) {
        const pitch = drawWidth * 4;
        const gaps: SnapshotRows[] = [];
        for (const {target, snapshot, pending, endRow} of this.colorWrites.values()) {
            if (target.format !== PixelFormat.RGBA_8888 || target.stride !== drawWidth ||
                pending.end <= address || pending.start >= address + height * pitch) continue;
            const column = (address - target.address) & (pitch - 1);
            if (column + width * 2 > pitch) continue;
            const available = this.memory.pendingVramRanges(pending, address, address + height * pitch);
            forEachRowGap(ranges, height, (first, end) => {
                const start = address + first * pitch, last = address + (end - 1) * pitch + width * 2;
                if (available.some(range => range.start <= start && last <= range.end)) {
                    gaps.push({snapshot, offset: (start - target.address) / 2, first, end, x: 0, width,
                        decodeWords: (encoder, owned) => this.decodePackedRows(encoder, snapshot, endRow, undefined, drawWidth, owned)});
                }
            });
        }
        if (gaps.length) {
            ranges.push(...gaps);
            ranges.sort((a, b) => a.first - b.first);
        }
    }

    private decodeDepthRows(encoder: GPUCommandEncoder, depth: DepthWrite, format = PixelFormat.RGBA_8888, linear = false,
                            owned?: GPUBuffer[]) {
        const {translation, snapshot, stride, rows} = depth;
        const key = linear || translation === 0x400 ? format : translation + format;
        const pipelines = linear ? this.decodeLinearDepth : this.decodeDepth!;
        const pipeline = pipelines[key] ??= this.device.createComputePipeline({layout: 'auto',
            compute: {module: this.transferModule, entryPoint: 'decodeDepth',
                constants: {decodeFormat: format, depthTranslation: translation, linearDepth: Number(linear)}}});
        return this.decodePackedRows(encoder, snapshot, rows, pipeline, stride / 2, owned);
    }

    private decodePackedRows(encoder: GPUCommandEncoder, snapshot: FramebufferSnapshot, endRow: number,
                             pipeline = this.decode565!, width = drawWidth, owned?: GPUBuffer[]) {
        const cached = this.disposed ? undefined : this.decodedPixels;
        const buffer = cached ?? this.device.createBuffer({size: drawWidth * this.capacity * 8,
            usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC});
        if (this.disposed) {
            // A queued texture keeps the old snapshot across a resize. Its
            // upload owns the scratch when the source framebuffer is gone.
            owned!.push(buffer);
        } else if (!cached) {
            this.decodedPixels = buffer;
            this.stats.webgpuBufferCount++;
        }
        // All copies are ordered on the GE queue. Several texture windows
        // can share the conversion until another snapshot uses the buffer.
        if (!cached || this.decodedSource !== snapshot || this.decodedPipeline !== pipeline) {
            const group = this.device.createBindGroup({layout: pipeline.getBindGroupLayout(0), entries: [
                {binding: 3, resource: {buffer}}, {binding: 5, resource: {buffer: snapshot.buffer!}},
            ]});
            const pass = encoder.beginComputePass();
            pass.setPipeline(pipeline);
            pass.setBindGroup(0, group);
            pass.dispatchWorkgroups(Math.ceil(width / 8), Math.ceil(endRow / 8));
            pass.end();
            if (!this.disposed) {
                this.decodedPipeline = pipeline;
                this.decodedSource = snapshot;
            }
        }
        return buffer;
    }

    // Effects can slide the framebuffer horizontally over the same padded
    // rows. Compose only the surviving parts of each write, newest pixels intact.
    private captureTextureStrips(ranges: SnapshotRows[], address: number, stride: number, format: PixelFormat,
                                 bytes: number, width: number, height: number) {
        const pitch = stride * bytes, limit = address + height * pitch;
        const rows = new Map<number, SnapshotRows[]>();
        for (const {target, snapshot, pending} of this.colorWrites.values()) {
            if (target.format !== format || target.stride !== stride || target.width >= stride ||
                pending.end <= address || pending.start >= limit) continue;
            for (const {start, end} of this.memory.pendingVramRanges(pending, address, limit)) {
                const y = Math.floor((start - address) / pitch);
                const row = address + y * pitch;
                const x = (start - row) / bytes, right = Math.min(width, (end - row) / bytes);
                if (x >= right || !Number.isInteger(x) || !Number.isInteger(right)) continue;
                const delta = (start - target.address) / bytes;
                const offset = Math.floor(delta / stride) * drawWidth + delta % stride;
                const parts = rows.get(y) ?? [];
                parts.push({snapshot, offset, first: y, end: y + 1, x, width: right - x});
                rows.set(y, parts);
            }
        }
        const previous = new Map<number, SnapshotRows>();
        for (let y = 0; y < height; y++) {
            const parts = rows.get(y);
            // Pending ranges are disjoint. Fall back to RAM for incomplete rows.
            if (!parts || parts.reduce((sum, part) => sum + part.width, 0) !== width) continue;
            for (const part of parts) {
                const above = previous.get(part.x);
                if (above && above.snapshot === part.snapshot && above.width === part.width && above.end === y &&
                    above.offset + (y - above.first) * drawWidth === part.offset) {
                    above.end++;
                } else {
                    ranges.push(part);
                    previous.set(part.x, part);
                }
            }
        }
    }

    private changesColor(state: GpuState, pageX?: number) {
        const next = colorTarget(state, pageX);
        return next && this.target ? !sameTarget(next, this.target) : next !== this.target;
    }

    changesTarget(state: GpuState, writesDepth: boolean, pageX?: number) {
        return this.changesColor(state, pageX) || this.changesDepth(state, writesDepth);
    }

    select(state: GpuState, writesDepth: boolean, encoder: GPUCommandEncoder, pageX?: number, invalidateDepthClear = true) {
        const changed = this.changesColor(state, pageX);
        const restore = changed || this.reloadColor;
        this.reloadColor = false;
        if (changed) {
            this.stencilRestored = false;
            this.target = colorTarget(state, pageX);
            this.surface = this.selectColorSurface(this.target);
            this.pass.colorAttachments = [this.surface.attachment];
        }
        if (this.changesDepth(state, writesDepth)) {
            this.stencilRestored = false;
            this.depthClear = undefined;
            this.selectDepth(state, changed, encoder);
        }
        if (writesDepth) {
            this.depthDrawCount++;
            if (state.clearing) this.smallDepth = undefined;
            // The driver can defer this until it encodes a depth-writing draw.
            if (invalidateDepthClear) this.depthClear = undefined;
            this.depthOffset = state.depthTest.bufferOffset & (Memory.EDRAM_SIZE - 16);
            this.depthStride = state.depthTest.bufferStride;
            // A small depth target can be followed immediately by GE commands.
            // Cover the union of the draws in this submission, up to the inclusive scissor.
            const scissor = state.clipPlane;
            const rows = Math.max(drawHeight, this.rows);
            const end = Math.min(rows, scissor.drawBottom + 1);
            this.endDepthRow = Math.max(this.endDepthRow, end);
            this.endDepthColumn = Math.max(this.endDepthColumn, scissor.drawRight + 1);
        }
        const target = this.target;
        if (!target) {
            if (restore) this.colorRevision++;
            this.saveStencil(this.depthSurface, encoder);
            return;
        }
        const dirty = this.memory.takeCpuVramWrites(target.address, target.size, target.stride * target.bytes);
        const validBeforeWrite = this.surface.scanoutValid;
        if (dirty) this.invalidateScanout(dirty.start, dirty.end, undefined, target.stride * target.bytes, dirty.rowBytes);
        if (!restore && !dirty) return;
        this.colorRevision++;
        const {write, stencil} = this.surface;
        // If VRAM still points to this snapshot, those rows have not been
        // touched by the CPU or another render target since they were drawn.
        const resident = !dirty && write && this.memory.hasPendingVramWrite(write.start, write.pending) ? write : undefined;
        if (target.format === PixelFormat.RGBA_5650) {
            // RGB565 draws cannot write stencil. Leave its previous owner on
            // the depth plane until a stencil restore or a depth eviction needs it.
            this.validColorRows = resident?.firstRow === 0 && resident.endRow === target.rows ? undefined :
                {first: resident?.firstRow ?? target.rows, end: resident?.endRow ?? 0};
            const scissor = state.clipPlane;
            const first = Math.min(target.rows, scissor.top), end = Math.min(target.rows, scissor.bottom + 1);
            const valid = this.validColorRows;
            // Restore small effects up to half the LCD height, including the
            // scissor edge that later draws may touch inside the same pass.
            const small = end - first <= drawHeight / 2 && (end - first) * target.width <= 96 * drawWidth;
            if (changed && valid && first < end && small && (first < valid.first || end > valid.end) &&
                scissor.scissorEnabled &&
                this.restoreColorFromSnapshots(target, encoder, first, end)) this.validColorRows = {first, end};
            return;
        }
        this.validColorRows = undefined;
        if ((resident?.firstRow === 0 && resident.endRow === target.rows) ||
            (!dirty && write && this.surface.scanoutValid && this.matchesDownloadedColor(write))) {
            if (stencil && this.depthSurface.pendingStencil === this.surface) return;
            if (this.depthSurface.deferredStencil === this.surface) {
                this.stencilRestored = true;
                return;
            }
            this.saveStencil(this.depthSurface, encoder);
            for (const plane of this.spareDepths) {
                if (plane.pendingStencil === this.surface) this.saveStencil(plane, encoder);
            }
            if (stencil) {
                this.depthSurface.deferredStencil = undefined;
                encoder.copyBufferToTexture({buffer: stencil, bytesPerRow: this.width},
                    {texture: this.depth, aspect: 'stencil-only'}, [this.width,this.height]);
                this.stencilRestored = true;
            }
            return;
        }
        // VRAM supersedes this color's old stencil, including any parked on
        // a different depth plane. Other colors still need their own backup.
        if (stencil) this.discardStencil(this.surface);
        this.saveStencil(this.depthSurface);
        if (changed && this.restoreColorFromSnapshots(target, encoder)) return;
        if (!restore && dirty?.rowBytes) {
            // Fog passes can rewrite the visible rows just to update stencil.
            // Retain subpixels only if all RGB bytes still match the download.
            const stencilOnly = validBeforeWrite && write && this.ratio > 1 && dirty.start === target.address &&
                dirty.rowBytes >= lcdWidth * 4 && this.matchesDownloadedColor(write, 0xffffff);
            if (this.uploadColorPatch(target, encoder, dirty, stencilOnly)) return;
        }
        // Upload native rows, then expand color and stencil together on the GPU.
        // A pitched target can share its padding with another surface.
        const rowBytes = target.width * target.bytes;
        const uploadSize = rowBytes * target.rows;
        if (this.restoreRGBA && this.allowLazyReadback && this.ratio > 1 && stencil &&
            !(rowBytes % 4) && !(target.width * this.ratio % 4) && uploadSize <= this.uploadPixels.byteLength) {
            const pitch = target.stride * target.bytes;
            const source = this.memory.readDisplay(target.address, target.size, pitch, rowBytes);
            this.uploadNativeColorRows(source, pitch, rowBytes, target.rows, this.prepareColorRestore());
            this.dispatchColorRestore(target, encoder, 0, 0, target.width, target.rows);
            return;
        }
        this.uploadColorRows(target, 0, target.rows);
    }

    private matchesDownloadedColor(write: ColorWrite, mask = -1) {
        const {target, snapshot, pending, firstRow, endRow} = write;
        if (!this.allowLazyReadback || !snapshot.buffer || pending.overwritten || target.bytes !== 4 ||
            target.stride !== drawWidth || target.width !== drawWidth || firstRow !== 0 || endRow !== target.rows ||
            this.memory.readableVramEnd(target.address) < target.address + target.size) return false;
        // A CPU read resolves the pending write but leaves the scaled surface
        // intact. Check every word since mutable views can bypass dirty tracking.
        const data = this.memory.readBytes(target.address, target.size);
        return snapshot.matchesColor(new Uint32Array(data.buffer, data.byteOffset, data.byteLength / 4), mask);
    }

    // A block transfer can restore a temporary effect in the corner of the
    // active scene. Rebuilding the whole scene from VRAM loses scaled detail.
    private uploadColorPatch(target: ColorTarget, encoder: GPUCommandEncoder, dirty: {start: number; end: number; rowBytes: number},
                             stencilOnly = false) {
        const stencil = this.surface.stencil;
        if (!this.restoreRGBA || !this.allowLazyReadback || !stencil) return false;
        const pitch = target.stride * target.bytes, offset = dirty.start - target.address;
        const x = (offset % pitch) / target.bytes, y = Math.floor(offset / pitch);
        const width = dirty.rowBytes / target.bytes, rows = (dirty.end - dirty.start - dirty.rowBytes) / pitch + 1;
        // Each shader invocation owns four host stencil bytes. Leave partial
        // pixels, unaligned words and writes crossing the pitch to the CPU.
        if (offset % target.bytes || dirty.rowBytes % 4 || x + width > target.width ||
            (x * this.ratio) % 4 || (width * this.ratio) % 4 || rows * dirty.rowBytes > this.uploadPixels.byteLength) return false;
        const data = new Uint8Array(this.uploadPixels.buffer, 0, rows * dirty.rowBytes);
        for (let row = 0; row < rows; row++) {
            data.set(this.memory.readBytes(dirty.start + row * pitch, dirty.rowBytes), row * dirty.rowBytes);
        }
        this.device.queue.writeBuffer(this.prepareColorRestore().pixels, 0, data);
        this.stats.webgpuUploadBytes += data.byteLength;
        // WebGPU requires a full stencil aspect copy. Preserve the live
        // samples around the patch, including any earlier draws.
        this.ensureStencil(encoder);
        encoder.copyTextureToBuffer({texture: this.depth, aspect: 'stencil-only'},
            {buffer: stencil, bytesPerRow: this.width}, [this.width, this.height]);
        this.dispatchColorRestore(target, encoder, x, y, width, rows, stencilOnly);
        return true;
    }

    // A projected reduction reads the current scene and modifies a narrow
    // strip in a separate page. The strip and the pixels between successive
    // rows can belong to different immutable snapshots.
    prepareStripReadback(next: GpuState) {
        const {target, surface: {write}} = this;
        if (!this.allowLazyReadback || !write?.snapshot.buffer || !target ||
            target.format !== PixelFormat.RGBA_8888 || target.address !== next.texture.mipmap.address ||
            target.width !== drawWidth || target.rows !== drawHeight || this.capacity !== drawHeight ||
            !this.memory.hasPendingVramWrite(write.start, write.pending)) return;
        const scratch = Memory.DEFAULT_FRAME_ADDRESS + (next.frameBuffer.lowAddress & (Memory.EDRAM_SIZE - 16));
        const end = scratch + 127 * 1024 + 64;
        const sources = [write.snapshot];
        for (const {start, pending, snapshot} of this.colorWrites.values()) {
            if (start < end && pending.end > scratch && !sources.includes(snapshot)) sources.push(snapshot);
        }
        if (this.transfers) for (const [pending, {snapshot}] of this.transfers) {
            if (pending.start < end && pending.end > scratch && !sources.includes(snapshot)) sources.push(snapshot);
        }
        const size = drawWidth * drawHeight * 4;
        if (!this.stripReadback) {
            this.stripReadback = this.device.createBuffer({size: size * 3, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST});
            this.stats.webgpuBufferCount++;
        }
        return FramebufferSnapshot.mapColors(this.device, this.stripReadback, sources, size);
    }

    applyDepthMask(scene: number, depth: number, scratch: number, clut: TextureState['clut']) {
        const {target, memory, device, lazyReadback} = this;
        const {write, stencil} = this.surface;
        if (!this.restoreRGBA || !this.allowLazyReadback || !lazyReadback || !stencil ||
            !target || target.address !== scene || target.format !== PixelFormat.RGBA_8888 ||
            target.width !== drawWidth || target.stride !== drawWidth || target.rows !== drawHeight ||
            this.capacity !== drawHeight || this.reloadColor || this.endColorRow || this.depthStride ||
            !write?.snapshot.buffer || write.firstRow || write.endRow !== drawHeight ||
            !memory.hasPendingVramWrite(scene, write.pending) || memory.hasCpuVramWrites(scene, target.size) ||
            memory.hasCpuVramWrites(depth, drawWidth * drawHeight * 2) || (this.transfers?.size ?? 0) >= 16) return false;
        let aligned = false;
        for (const [pending, source] of this.depthWrites) {
            if (source.snapshot === write.snapshot && source.base === depth && source.translation === 1024 &&
                source.stride === drawWidth && source.rows === drawHeight && memory.hasPendingVramWrite(depth, pending)) {
                aligned = true;
                break;
            }
        }
        if (!aligned) return false;
        const output = lazyReadback.capture(this.packed.size, {firstColorRow: 0, colorRows: drawHeight,
            columns: drawWidth, depthRows: 0, stencil: true});
        if (!output) return false;
        if (!this.depthMask) {
            const data = new Uint32Array(7 + 256);
            const pipeline = device.createComputePipeline({layout: 'auto', compute: {module: this.transferModule,
                entryPoint: 'applyDepthMask', constants: {restoreScale: this.ratio}}});
            const buffer = device.createBuffer({size: data.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST});
            this.stats.webgpuBufferCount++;
            this.depthMask = {pipeline, buffer, data};
        }
        const {pipeline, buffer, data} = this.depthMask;
        const {snapshot, shift, mask, indexOffset} = clut;
        data[0] = shift;
        data[1] = drawWidth * drawHeight;
        for (let i = 0; i < 256; i++) data[7 + i] = snapshot[((i & mask) | indexOffset) * 2 + 1];
        device.queue.writeBuffer(buffer, 0, data);
        const group = device.createBindGroup({layout: pipeline.getBindGroupLayout(0), entries: [
            {binding: 3, resource: {buffer: output.buffer}}, {binding: 5, resource: {buffer: write.snapshot.buffer}},
            {binding: 7, resource: {buffer: stencil}}, {binding: 9, resource: {buffer}},
        ]});
        const encoder = device.createCommandEncoder();
        // The mask leaves the last 32 columns of the stencil buffer untouched.
        this.saveStencil(this.depthSurface, encoder);
        const pass = encoder.beginComputePass();
        pass.setPipeline(pipeline);
        pass.setBindGroup(0, group);
        pass.dispatchWorkgroups(drawWidth / 32, drawHeight / 8);
        pass.end();
        this.depthSurface.deferredStencil = undefined;
        encoder.copyBufferToTexture({buffer: stencil, bytesPerRow: this.width},
            {texture: this.depth, aspect: 'stencil-only'}, [this.width,this.height]);
        this.surface.probes?.stage(encoder, output.buffer, 0, drawHeight);
        device.queue.submit([encoder.finish()]);
        this.markColorRows(0, this.height, lcdWidth * this.ratio);
        this.storeSnapshot(output.snapshot);
        // The last 16 pixels of every row are still observable through scratch.
        this.deferVramCopy(output.snapshot, (lcdWidth - 16) * 4, scratch, 1024, 64, drawHeight);
        return true;
    }

    // Predict the shape only. Each copy uses the current immutable RGBA
    // snapshot, including its stencil byte, and has its own CPU result.
    private async mapTransfer(source: GPUBuffer, offset: number, widthBytes: number, height: number) {
        if (!this.transferReadback) {
            this.transferReadback = this.device.createBuffer({size: maxTransferReadback, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST});
            this.stats.webgpuBufferCount++;
        }
        const staging = this.transferReadback;
        const encoder = this.device.createCommandEncoder();
        for (let y = 0; y < height; y++) {
            encoder.copyBufferToBuffer(source, offset + y * drawWidth * 4, staging, y * widthBytes, widthBytes);
        }
        this.device.queue.submit([encoder.finish()]);
        const size = widthBytes * height;
        await staging.mapAsync(GPUMapMode.READ, 0, size);
        try { return new Uint8Array(staging.getMappedRange(0, size)).slice(); }
        finally { staging.unmap(); }
    }

    private deferVramCopy(snapshot: FramebufferSnapshot, offset: number, dst: number, dstPitch: number,
                          widthBytes: number, height: number, packed16?: SnapshotRows['packed16']) {
        const transfers = this.transfers ??= new Map();
        const size = (height - 1) * dstPitch + widthBytes;
        let mapped: Uint8Array | undefined;
        const copy = snapshot.retain((destination, pixels) => {
            if (packed16) {
                const words = new Uint16Array(destination.buffer, destination.byteOffset, size / 2);
                for (let y = 0; y < height; y++) {
                    const srcRow = offset / 2 + y * drawWidth, dstRow = y * dstPitch / 2;
                    for (let x = 0; x < widthBytes / 2; x++) {
                        const pixel = pixels[srcRow + x];
                        words[dstRow + x] = PixelConverter.packFramebufferColor(packed16.format, pixel, 0, pixel >>> 24);
                    }
                }
                return;
            }
            for (let y = 0; y < height; y++) {
                const row = pixels.byteOffset + offset + y * drawWidth * 4;
                destination.set(new Uint8Array(pixels.buffer, row, widthBytes), y * dstPitch);
            }
        });
        const pending = this.memory.deferVramWrite(dst, size, dstPitch, destination => {
            transfers.delete(pending);
            if (destination && mapped) destination.set(mapped);
            copy(mapped ? undefined : destination);
        }, dst, {writtenRowBytes: widthBytes, replaceOverlaps: true});
        if (snapshot.buffer && !packed16 && widthBytes === dstPitch && size <= maxTransferReadback && height <= 32 &&
            !((offset | widthBytes) & 3)) {
            const last = this.recentTransferRead;
            let ready: Promise<void> | undefined;
            if (last && last.widthBytes === widthBytes && last.height === height &&
                this.stats.presentedFrames - last.frame <= 4 && (!this.transferReadback || this.transferReadback.mapState === 'unmapped')) {
                ready = this.mapTransfer(snapshot.buffer, offset, widthBytes, height).then(bytes => { mapped = bytes; },
                    () => { /* A cancelled map leaves the synchronous snapshot path available. */ });
            }
            pending.prepareRead = () => {
                this.recentTransferRead = {widthBytes, height, frame: this.stats.presentedFrames};
                return ready;
            };
        }
        transfers.set(pending, {snapshot, offset, packed16});
    }

    // Keep an immutable view of a color rectangle across TRXKICK. A game can
    // draw over the original pixels before copying the saved rectangle back.
    copyVram({src, srcPitch, dst, dstPitch, widthBytes, height}: VramTransfer) {
        if (!this.restoreRGBA) return false;
        const transfers = this.transfers ??= new Map();
        // Many small copies can retain the same large snapshot. Bound the
        // number of ranges that every subsequent restore has to inspect.
        if (transfers.size >= 16) return false;
        const defer = (snapshot: FramebufferSnapshot, offset: number, packed16?: SnapshotRows['packed16']) => {
            this.deferVramCopy(snapshot, offset, dst, dstPitch, widthBytes, height, packed16);
            return true;
        };
        for (const [pending, source] of transfers) {
            if (pending.rowBytes === srcPitch && pending.writtenRowBytes === widthBytes &&
                pending.end === src + (height - 1) * srcPitch + widthBytes && this.memory.hasPendingVramWrite(src, pending)) {
                return defer(source.snapshot, source.offset, source.packed16);
            }
        }
        for (const {target, snapshot, start, pending} of this.colorWrites.values()) {
            if (target.stride * target.bytes !== srcPitch ||
                src < start || src + (height - 1) * srcPitch + widthBytes > pending.end ||
                !this.memory.hasPendingVramWrite(start, pending)) continue;
            const delta = src - target.address, column = delta % srcPitch;
            if (column + widthBytes > target.width * target.bytes) continue;
            const packed16 = target.bytes === 2 ? {base: drawWidth * this.capacity * 8, format: target.format} : undefined;
            return defer(snapshot, Math.floor(delta / srcPitch) * drawWidth * target.bytes + column, packed16);
        }
        return false;
    }

    private restoreColorFromSnapshots(target: ColorTarget, encoder: GPUCommandEncoder, firstRow = 0, endRow = target.rows,
                                      early = false) {
        const pipeline = this.restoreRGBA;
        const rgb565 = target.format === PixelFormat.RGBA_5650;
        if (!pipeline || !this.allowLazyReadback || (!rgb565 && target.stride !== target.width)) return false;
        // A clipped RGBA target can still have a whole number of rows before
        // the eDRAM boundary. Keep the CPU fallback for a partial last row.
        if (target.bytes === 4 && target.truncated &&
            target.address + target.size !== Memory.DEFAULT_FRAME_ADDRESS + Memory.EDRAM_SIZE) return false;
        const pitch = target.stride * target.bytes, rowBytes = target.width * target.bytes;
        const address = target.address + firstRow * pitch, end = target.address + (endRow - 1) * pitch + rowBytes;
        const sources: {snapshot: FramebufferSnapshot; start: number; end: number; sourceOffset: number; depth?: DepthWrite}[] = [];
        const appendRows = (pending: VramWrite, snapshot: FramebufferSnapshot, offset: number, packedPitch: number) => {
            const pitch = pending.rowBytes;
            for (const range of this.memory.pendingVramRanges(pending, address, end)) {
                // A 16-bit guest write can leave a partial RGBA word. Import
                // only complete words directly and let memory supply the rest.
                let first = Math.max(address, (range.start + 3) & ~3);
                const last = Math.min(end, range.end & ~3);
                // Narrow rows are consecutive in VRAM but the snapshot always
                // has a 512-pixel pitch. Split a run at each source row.
                while (first < last) {
                    const delta = first - pending.start;
                    const row = Math.floor(delta / pitch), column = delta % pitch;
                    const next = pitch === packedPitch ? last : Math.min(last, first + pitch - column);
                    sources.push({snapshot, start: first, end: next, sourceOffset: offset + row * packedPitch + column});
                    first = next;
                }
            }
        };
        for (const {target: source, snapshot, pending, firstRow} of this.colorWrites.values()) {
            if (source.width !== source.stride && source.bytes === 4) continue;
            const packedPitch = drawWidth * source.bytes;
            const nativeOffset = source.bytes === 2 ? drawWidth * this.capacity * 8 : 0;
            appendRows(pending, snapshot, nativeOffset + firstRow * packedPitch, packedPitch);
        }
        if (this.transfers) for (const [pending, {snapshot, offset, packed16}] of this.transfers) {
            appendRows(pending, snapshot, (packed16?.base ?? 0) + offset, drawWidth * (packed16 ? 2 : 4));
        }
        // All physical spans of a translated bank share the same decode.
        for (const [pending, depth] of this.depthWrites) {
            for (const range of this.memory.pendingVramRanges(pending, address, end)) {
                const first = (range.start + 3) & ~3, last = range.end & ~3;
                if (first < last) {
                    // Depth conversions share a buffer ordered by the draw submission.
                    if (early) return false;
                    sources.push({snapshot: depth.snapshot, start: first, end: last, sourceOffset: first - depth.base, depth});
                }
            }
        }
        if (!sources.length) return false;
        sources.sort((a, b) => a.start - b.start);
        const rows: {start: number; end: number; offset: number}[] = [];
        if (rowBytes === pitch) rows.push({start: address, end, offset: 0});
        else for (let row = firstRow; row < endRow; row++) {
            const start = target.address + row * pitch;
            rows.push({start, end: start + rowBytes, offset: (row - firstRow) * rowBytes});
        }
        if (!sources.some(source => rows.some(row => row.start < source.end && source.start < row.end))) return false;
        const restore = this.prepareColorRestore(early);
        const pixels = restore.pixels;
        const uploadGap = (first: number, last: number, offset: number) => {
            if (first === last) return;
            const bytes = this.memory.readBytes(first, last - first);
            this.device.queue.writeBuffer(pixels, offset, bytes.slice());
            this.stats.webgpuUploadBytes += bytes.byteLength;
        };
        for (const {snapshot} of sources) snapshot.keep();
        try {
            let index = 0;
            for (const row of rows) {
                let first = row.start;
                while (index < sources.length && sources[index].end <= first) index++;
                for (let n = index; n < sources.length && sources[n].start < row.end; n++) {
                    const source = sources[n];
                    const copyStart = Math.max(first, source.start), copyEnd = Math.min(row.end, source.end);
                    if (copyStart >= copyEnd) continue;
                    uploadGap(first, copyStart, row.offset + first - row.start);
                    const buffer = source.depth ? this.decodeDepthRows(encoder, source.depth) :
                        source.snapshot.buffer!;
                    encoder.copyBufferToBuffer(buffer, source.sourceOffset + copyStart - source.start, pixels,
                        row.offset + copyStart - row.start, copyEnd - copyStart);
                    first = copyEnd;
                }
                uploadGap(first, row.end, row.offset + first - row.start);
            }
        } finally {
            for (const {snapshot} of sources) snapshot.release();
        }
        this.dispatchColorRestore(target, encoder, 0, firstRow, target.width, endRow - firstRow, false, restore);
        return true;
    }

    private prepareColorRestore(early = false) {
        const existing = early ? this.earlyColorRestore : this.colorRestore;
        if (existing) return existing;
        const buffers: ColorRestoreBuffers = {
            pixels: this.device.createBuffer({size: drawWidth * this.capacity * 4,
                usage: GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST | GPUBufferUsage.STORAGE}),
            rows: this.device.createBuffer({size: this.restoreRowData.byteLength,
                usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST}),
            unusedStencil: this.device.createBuffer({size: 4, usage: GPUBufferUsage.STORAGE}),
            groups: new WeakMap(),
        };
        if (early) this.earlyColorRestore = buffers;
        else this.colorRestore = buffers;
        this.stats.webgpuBufferCount += 3;
        return buffers;
    }

    private uploadNativeColorRows(source: Uint8Array, pitch: number, rowBytes: number, rows: number, restore: ColorRestoreBuffers) {
        const data = new Uint8Array(this.uploadPixels.buffer, 0, rows * rowBytes);
        if (pitch === rowBytes) data.set(source);
        else {
            for (let row = 0; row < rows; row++) {
                const start = row * pitch;
                data.set(source.subarray(start, start + rowBytes), row * rowBytes);
            }
        }
        this.device.queue.writeBuffer(restore.pixels, 0, data);
        this.stats.webgpuUploadBytes += data.byteLength;
    }

    private dispatchColorRestore(target: ColorTarget, encoder: GPUCommandEncoder, x: number, y: number, width: number, rows: number,
                                 stencilOnly = false, restore = this.prepareColorRestore(), surface = this.surface) {
        const {pixels, groups} = restore, pipeline = this.restoreRGBA!, stencil = surface.stencil;
        let group = groups.get(surface);
        if (!group) {
            group = this.device.createBindGroup({layout: pipeline.getBindGroupLayout(0), entries: [
                {binding: 5, resource: {buffer: pixels}}, {binding: 6, resource: surface.attachment.view},
                {binding: 7, resource: {buffer: stencil ?? restore.unusedStencil}}, {binding: 8, resource: {buffer: restore.rows}},
            ]});
            groups.set(surface, group);
        }
        const height = rows * this.ratio;
        this.restoreRowData.set([x * this.ratio, y * this.ratio, width, height, target.format, +stencilOnly]);
        this.device.queue.writeBuffer(restore.rows, 0, this.restoreRowData);
        const pass = encoder.beginComputePass();
        pass.setPipeline(pipeline);
        pass.setBindGroup(0, group);
        pass.dispatchWorkgroups(Math.ceil(width * this.ratio / 32), Math.ceil(height / 8));
        pass.end();
        if (target.bytes === 4 && this.ratio === 1 && width === drawWidth) {
            encoder.copyBufferToTexture({buffer: pixels, bytesPerRow: this.width * 4}, {texture: surface.color, origin: [0, y]}, [this.width,height]);
        }
        if (stencil) {
            // A complete restore also writes native alpha into the color
            // texture. Packing can use it until a draw needs real stencil.
            if (this.allowDeferredStencil && !stencilOnly && !x && !y && width === target.width && rows === target.rows) {
                this.depthSurface.deferredStencil = surface;
            } else {
                this.depthSurface.deferredStencil = undefined;
                encoder.copyBufferToTexture({buffer: stencil, bytesPerRow: this.width},
                    {texture: this.depth, aspect: 'stencil-only'}, [this.width,this.height]);
            }
            this.stencilRestored = true;
        }
    }

    prepareDisplayOverwrite(rect: Rect) {
        const target = this.target;
        if (target?.format === PixelFormat.RGBA_5650 && target.width === lcdWidth && target.rows === drawHeight &&
            !rect.x && !rect.y && rect.width === lcdWidth * this.ratio && rect.height === drawHeight * this.ratio) {
            this.validColorRows = undefined;
        }
    }

    private restoreColorRowsEarly(target: ColorTarget, first: number, end: number, neededFirst: number, neededEnd: number) {
        if (!this.allowEarlyColorRestore || !this.allowLazyReadback || !this.restoreRGBA ||
            target.format !== PixelFormat.RGBA_5650 || target.width !== target.stride || target.width > drawWidth / 2) return false;
        const pitch = target.stride * target.bytes;
        const low = target.address + neededFirst * pitch, high = target.address + neededEnd * pitch;
        if (![...this.colorWrites.keys()].some(write =>
            write.start < high && low < write.end && this.memory.pendingVramRanges(write, low, high).length)) return false;
        // Earlier draws in the pending encoder only use the valid rows.
        // Restore the remaining rows ahead of those draws using their own
        // buffers, so an inline restore already encoded there stays intact.
        const encoder = this.device.createCommandEncoder();
        if (!this.restoreColorFromSnapshots(target, encoder, first, end, true)) return false;
        this.device.queue.submit([encoder.finish()]);
        return true;
    }

    ensureColorRows(y: number, height: number, encoder?: GPUCommandEncoder) {
        const target = this.target, valid = this.validColorRows;
        if (!target || !valid) return;
        const first = Math.min(target.rows, Math.floor(y / this.ratio));
        const end = Math.min(target.rows, Math.ceil((y + height) / this.ratio));
        if (first === end) return;
        const empty = valid.first >= valid.end;
        const missingFirst = empty ? first : valid.end;
        if (end > valid.end && (empty || first >= valid.first) &&
            this.restoreColorRowsEarly(target, missingFirst, target.rows, missingFirst, end)) {
            valid.first = Math.min(first, valid.first);
            valid.end = target.rows;
            if (valid.first === 0) this.validColorRows = undefined;
            return;
        }
        // Earlier draws in this encoder only accessed the valid interval.
        // Queue uploads of its missing rows cannot overwrite those draws.
        if (empty) {
            // Before the first render pass the actual draw bounds can be
            // much tighter than the scissor used when binding the target.
            if (!encoder || !this.restoreColorFromSnapshots(target, encoder, first, end)) {
                this.uploadColorRows(target, first, end);
            }
            valid.first = first;
            valid.end = end;
        } else {
            if (first < valid.first) {
                if (this.restoreColorRowsEarly(target, 0, valid.first, first, valid.first)) valid.first = 0;
                else this.uploadColorRows(target, first, valid.first);
            }
            if (end > valid.end) this.uploadColorRows(target, valid.end, end);
            valid.first = Math.min(valid.first, first);
            valid.end = Math.max(valid.end, end);
        }
        if (valid.first === 0 && valid.end === target.rows) this.validColorRows = undefined;
    }

    // A transfer can include offscreen passes or just part of the back
    // buffer. The visible buffer was already flushed to VRAM at save time.
    restoreDisplay(frame: DisplayFrameBuffer) {
        const address = frame.address & Memory.MASK;
        const {bufferWidth: stride, pixelFormat: format} = frame;
        if (!Number.isInteger(stride) || stride < lcdWidth || format < 0 || format > PixelFormat.RGBA_8888) return false;
        const bytes = PixelConverter.getSizeInBytes(format, 1);
        const size = (stride * (drawHeight - 1) + lcdWidth) * bytes;
        if (address < Memory.DEFAULT_FRAME_ADDRESS || address + size > Memory.DEFAULT_FRAME_ADDRESS + Memory.EDRAM_SIZE ||
            address % bytes) return false;
        this.uploadColorRows({address, width: lcdWidth, stride, format, bytes, size, rows: drawHeight, truncated: false}, 0, drawHeight, true);
        const encoder = this.device.createCommandEncoder();
        this.copyToDisplay(encoder, this.scratch);
        this.device.queue.submit([encoder.finish()]);
        return true;
    }

    private uploadColorRows(target: ColorTarget, first: number, end: number, preview = false) {
        const {address, width, stride, format, bytes} = target;
        const rows = end - first, rowBytes = width * bytes, pitch = stride * bytes;
        const size = (rows - 1) * pitch + rowBytes;
        const source = this.memory.readDisplay(address + first * pitch, size, pitch, rowBytes);
        const hostWidth = width * this.ratio, hostHeight = rows * this.ratio;
        const nativeSize = rows * rowBytes;
        if (format === PixelFormat.RGBA_5650 && this.restoreRGBA && this.allowLazyReadback && this.ratio > 1 &&
            !(rowBytes % 4) && !(hostWidth % 4) && nativeSize >= minNativeColorUpload && nativeSize <= this.uploadPixels.byteLength) {
            // Submit ahead of the pending draw encoder, just like the CPU upload.
            // The early buffers cannot overwrite its inline restoration data.
            const restore = this.prepareColorRestore(true);
            this.uploadNativeColorRows(source, pitch, rowBytes, rows, restore);
            const encoder = this.device.createCommandEncoder();
            this.dispatchColorRestore(target, encoder, 0, first, width, rows, false, restore, preview ? this.scratch : this.surface);
            this.device.queue.submit([encoder.finish()]);
            return;
        }
        const rgba = bytes === 4 ? new Uint32Array(source.buffer, source.byteOffset, size / 4) :
            PixelConverter.decode(format, source, this.uploadPixels.length >= size / 2
                ? this.uploadPixels.subarray(0, size / 2) : new Uint32Array(size / 2));
        const stencil = !preview && PixelConverter.framebufferStencilBits(format);
        const pixels = hostWidth * hostHeight;
        if (!this.uploadColor || this.uploadColor.length < pixels) this.uploadColor = new Uint32Array(pixels);
        const color = this.uploadColor.subarray(0, pixels);
        const stencilPixels = stencil ? (this.uploadStencil ??= new Uint8Array(this.width * this.height)) : undefined;
        for (let y = 0; y < hostHeight; y++) {
            const row = Math.floor(y / this.ratio) * stride;
            for (let x = 0; x < hostWidth; x++) {
                const pixel = rgba[row + Math.floor(x / this.ratio)];
                color[y * hostWidth + x] = pixel;
                if (stencilPixels) stencilPixels[y * this.width + x] = pixel >>> 24;
            }
        }
        this.device.queue.writeTexture({texture: preview ? this.scratch.color : this.color, origin: [0, first * this.ratio]}, color,
            {bytesPerRow: hostWidth * 4}, [hostWidth, hostHeight]);
        this.stats.webgpuUploadBytes += color.byteLength;
        if (stencilPixels) {
            this.depthSurface.deferredStencil = undefined;
            this.stencilRestored = false;
            this.device.queue.writeTexture({texture: this.depth, aspect: 'stencil-only'}, stencilPixels,
                {bytesPerRow: this.width}, [this.width, this.height]);
            this.stats.webgpuUploadBytes += stencilPixels.byteLength;
        }
    }

    present(encoder: GPUCommandEncoder) {
        this.ensureColorRows(0, this.height);
        this.copyToDisplay(encoder, this.surface);
    }

    refreshDisplay() {
        const source = this.presented;
        if (!source || (source.scanoutDirty && !source.scanoutValid)) return;
        // A frozen debugger frame can be marked dirty after the transfer was
        // replayed. Resizing must not consume the next display latch.
        const encoder = this.device.createCommandEncoder();
        this.blitDisplay(encoder, source, false);
        this.device.queue.submit([encoder.finish()]);
    }

    private copyToDisplay(encoder: GPUCommandEncoder, source: ColorSurface, profiler?: ShaderProfiler) {
        this.presented = source;
        source.scanoutDirty = false;
        this.blitDisplay(encoder, source, true, profiler);
    }

    private blitDisplay(encoder: GPUCommandEncoder, source: ColorSurface, advance: boolean, profiler?: ShaderProfiler) {
        const start = profiler?.beginHostOperation();
        const texture = this.context.getCurrentTexture();
        profiler?.endHostOperation('canvas texture acquisition', start);
        let input = source.color;
        if (this.resolve) {
            input = this.filter?.resolveTarget(this.width / 2, drawHeight * this.ratio / 2) ?? texture;
            const pass = encoder.beginRenderPass({label: 'PSP display resolve', colorAttachments: [
                {view: input.createView(), loadOp: 'clear', storeOp: 'store'},
            ]});
            pass.setPipeline(this.resolve);
            pass.setBindGroup(0, source.resolveGroup!);
            pass.draw(3);
            pass.end();
        } else if (!this.filter) {
            encoder.copyTextureToTexture({texture: source.color}, {texture}, [this.width, drawHeight * this.ratio]);
        }
        if (advance) this.filter?.present(encoder, input, texture, this.context, this.stats);
        else this.filter?.draw(encoder, input, texture);
    }

    markColorRows(y: number, height: number, right = this.width) {
        const end = Math.ceil((y + height) / this.ratio);
        this.firstColorRow = Math.min(this.firstColorRow, Math.floor(y / this.ratio));
        this.endColorRow = Math.max(this.endColorRow, end);
        this.endColorColumn = Math.max(this.endColorColumn, Math.ceil(right / this.ratio));
        if (right > lcdWidth * this.ratio) this.endPaddingRow = Math.max(this.endPaddingRow, end);
    }

    markStencilWritten() {
        this.stencilRestored = false;
    }

    beginSmallDepth(clear: Framebuffer['depthClear']) {
        const color = this.target;
        if (!clear || !color || this.depthDrawCount !== 1 || !this.allowLazyReadback || !this.lazyReadback ||
            this.ratio <= 1 || clear.left < 0 || clear.top < 0 || clear.right > this.depthStride ||
            this.depthStride > 64 || clear.bottom > 64) return;
        const range = this.memory.vramMappedRange(this.depthAddress, (clear.bottom * this.depthStride) * 2);
        // Mixed color/depth targets depend on the ordering of individual GPU draws.
        if (range.start + range.size > Memory.DEFAULT_FRAME_ADDRESS + Memory.EDRAM_SIZE ||
            (range.start < color.address + color.size && color.address < range.start + range.size)) return;
        this.smallDepth = new SmallDepthBuffer(clear, clear.value);
    }

    private get depthAddress() { return Memory.DEFAULT_FRAME_ADDRESS + Memory.EDRAM_SIZE * 3 + this.depthOffset; }

    private mapDepthRect(rect: DepthRectangle, width: number) {
        const address = this.depthAddress;
        const memory = this.memory;
        const stride = this.depthStride, translation = memory.vramTranslation;
        const cached = this.depthTransferLayout;
        if (cached?.address === address && cached.stride === stride && cached.translation === translation &&
            cached.rect.left === rect.left && cached.rect.right === rect.right &&
            cached.rect.top === rect.top && cached.rect.bottom === rect.bottom) return cached;
        const {start, size} = memory.vramMappedRange(address, rect.bottom * stride * 2);
        const runs: DepthTransferLayout['runs'] = [];
        for (let y = rect.top; y < rect.bottom; y++) {
            const row = address + (y * stride + rect.left) * 2;
            for (let x = 0; x < width;) {
                const virtual = row + x * 2;
                const count = memory.vramContiguousBytes(virtual, (width - x) * 2) / 2;
                const physical = (memory.mapVramAddress(virtual) - start) / 2;
                const source = (y - rect.top) * width + x;
                runs.push({source, physical, count});
                x += count;
            }
        }
        runs.sort((a, b) => a.physical - b.physical);
        const holes: VramRange[] = [];
        let end = start;
        for (const {physical, count} of runs) {
            const next = start + physical * 2;
            if (end < next) holes.push({start: end, end: next});
            end = next + count * 2;
        }
        if (end < start + size) holes.push({start: end, end: start + size});
        return this.depthTransferLayout = {address, stride, translation, rect, start, size, runs, holes};
    }

    private storeSmallDepth(buffer: SmallDepthBuffer) {
        const {address, start, size, runs, holes} = this.mapDepthRect(buffer.rect, buffer.width);
        const words = new Uint16Array(size / 2);
        for (const {source, physical, count} of runs) {
            for (let i = 0; i < count; i++) words[physical + i] = buffer.pixels[source + i];
        }
        this.invalidateScanout(start, start + size);
        // Keep the worker's existing visibility barrier. Only the producer of
        // the bytes changes, so reads do not need to wait for the GPU queue.
        const bytes = new Uint8Array(words.buffer);
        this.memory.deferVramWrite(start, size, size, destination => destination?.set(bytes), address, {rasterizedHoles: holes});
    }

    stage(encoder: GPUCommandEncoder, trackStencil = false) {
        this.stagedNativeColor = undefined;
        if (!trackStencil || !this.target) this.ensureStencil(encoder);
        const color = this.colorWriteRows();
        const depthRows = this.smallDepth ? 0 : this.depthRows;
        this.stagedNoWrites = !!this.target && !color && !depthRows;
        if (this.stagedNoWrites) return;
        const stencil = this.target?.format !== PixelFormat.RGBA_5650;
        const depthWidth = depthRows ? Math.min(drawWidth, this.depthStride) : 0;
        const columns = Math.max(color?.target.width ?? 0, depthWidth);
        const rows = {firstColorRow: color?.first ?? 0, colorRows: color ? color.end - color.first : 0, depthRows, stencil, columns};
        const deferred = this.target && this.allowLazyReadback ? this.lazyReadback?.capture(this.packed.size, rows) : undefined;
        if (!deferred) this.ensureStencil(encoder);
        this.stagedSnapshot = deferred?.snapshot;
        // The mapped path also supplies the headless screenshot. Keep the full
        // layout there and only scope the snapshots consumed through VRAM.
        const colorRows = deferred ? rows.colorRows : this.capacity;
        const packedDepthRows = deferred ? depthRows : this.capacity;
        const format = this.target?.format ?? PixelFormat.RGBA_8888;
        const alpha = this.depthSurface.deferredStencil === this.surface ? packAlphaFromColor : 0;
        const firstColorRow = deferred ? rows.firstColorRow : 0;
        const packFormat = format | alpha;
        const rowData = this.packRowData;
        // Consecutive snapshots can use the same rectangle and format even
        // when they pack different surfaces or write to different buffers.
        if (rowData[0] !== firstColorRow || rowData[1] !== colorRows || rowData[2] !== packedDepthRows || rowData[3] !== packFormat) {
            rowData[0] = firstColorRow;
            rowData[1] = colorRows;
            rowData[2] = packedDepthRows;
            rowData[3] = packFormat;
            this.device.queue.writeBuffer(this.packRows, 0, rowData);
        }
        const pass = encoder.beginComputePass();
        pass.setPipeline(this.pack);
        pass.setBindGroup(0, this.packTo(deferred?.buffer ?? this.packed));
        pass.dispatchWorkgroups(
            Math.ceil((deferred ? columns : drawWidth) / packColumnsPerWorkgroup),
            Math.ceil(Math.max(colorRows, packedDepthRows) / packWorkgroupSize),
        );
        pass.end();
        if (!deferred) encoder.copyBufferToBuffer(this.packed, 0, this.mapped, 0, this.mapped.size);
        else {
            if (color) {
                this.surface.probes?.stage(encoder, deferred.buffer, color.first, color.end);
                this.stagedNativeColor = this.stagePitchedColor(encoder, deferred.buffer, color.target, color.first, color.end) ??
                    this.stageNativeColor(encoder, deferred.buffer, color.target, color.first, color.end) ??
                    this.stageRgbaColor(encoder, deferred.buffer, color.target, color.first, color.end);
            }
            if (depthRows) this.stageDepthProbe(encoder, deferred.snapshot, deferred.buffer, depthRows);
        }
        // Callers that encode their own render passes may have changed stencil.
        if (this.surface.stencil && color && (!trackStencil || !this.stencilRestored)) {
            this.depthSurface.pendingStencil = this.surface;
            if (!deferred) this.saveStencil(this.depthSurface, encoder, true);
        }
    }

    private stageDepthProbe(encoder: GPUCommandEncoder, snapshot: FramebufferSnapshot, source: GPUBuffer, rows: number) {
        const probes = this.depthSurface.probes;
        if (!probes?.hasPrediction) return;
        const stride = this.depthStride, translation = this.memory.vramTranslation;
        if (this.decodeDepth && stride === drawWidth && translation && !(this.depthOffset % translation) &&
            !(rows & 7) && (rows * stride * 2) % translation === 0 && this.depthWidth(this.depthAddress, stride) === drawWidth) {
            const base = Memory.DEFAULT_FRAME_ADDRESS + this.depthOffset;
            const size = rows * stride * 2;
            const range = this.memory.vramMappedRange(this.depthAddress, size);
            if (range.start === base && range.size === size) {
                // The same conversion used for texture aliases can produce a
                // complete physical plane for the CPU, without a second swizzle.
                const packed = this.decodeDepthRows(encoder, {snapshot, base, stride, rows, translation});
                probes.stage(encoder, packed, 0, rows, 0, 'physicalDepth');
                return;
            }
        }
        probes.stage(encoder, source, 0, rows, drawWidth * this.capacity * 4);
    }

    private smallNativeColorSize(target: ColorTarget, first: number, end: number) {
        const pitch = target.stride * target.bytes;
        const size = (end - first) * pitch;
        return target.bytes === 2 && target.width === target.stride && !(pitch & 3) && size <= maxTransferReadback ? size : 0;
    }

    private stageNativeColor(encoder: GPUCommandEncoder, source: GPUBuffer, target: ColorTarget, first: number, end: number) {
        if (!this.recentNativeColorReads.size || !this.smallNativeColorSize(target, first, end)) return;
        const pitch = target.stride * 2;
        const seen = this.recentNativeColorReads.get(target.address + first * pitch);
        if (seen === undefined || this.stats.presentedFrames - seen > nativeColorReadWindow) return;
        let staging = this.nativeColorReadbacks.find(buffer => buffer.mapState === 'unmapped');
        if (!staging) {
            if (this.nativeColorReadbacks.length >= 2) return;
            staging = this.device.createBuffer({size: maxTransferReadback, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST});
            this.nativeColorReadbacks.push(staging);
            this.stats.webgpuBufferCount++;
        }
        // The pack pass already sampled these pixels and applied the native stencil bits.
        const nativeBase = drawWidth * this.capacity * 8;
        for (let y = first; y < end; y++) {
            encoder.copyBufferToBuffer(source, nativeBase + y * drawWidth * 2, staging, (y - first) * pitch, pitch);
        }
        return staging;
    }

    private canMapRgbaColor(target: ColorTarget, first: number, end: number) {
        return !this.webKit && target.format === PixelFormat.RGBA_8888 && target.width > 64 &&
            target.width <= drawWidth / 2 && end - first >= minRgbaReadbackRows;
    }

    private acquireSnapshotReadback() {
        const available = this.snapshotReadbacks.find(buffer => buffer.mapState === 'unmapped');
        if (available || this.snapshotReadbacks.length >= 2) return available;
        const buffer = this.device.createBuffer({size: drawWidth * this.capacity * 4,
            usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST});
        this.snapshotReadbacks.push(buffer);
        this.stats.webgpuBufferCount++;
        return buffer;
    }

    private stageRgbaColor(encoder: GPUCommandEncoder, source: GPUBuffer, target: ColorTarget, first: number, end: number) {
        if (!this.canMapRgbaColor(target, first, end)) return;
        const previous = this.recentRgbaReads.get(target.address + first * target.stride * 4);
        if (!previous || previous.endRow !== end || previous.hits < rgbaReadbackWarmupFrames ||
            this.stats.presentedFrames - previous.frame > 1) return;
        const staging = this.acquireSnapshotReadback();
        if (!staging) return;
        // The RGBA plane has a fixed host pitch even when the PSP draws a narrow target.
        const pitch = drawWidth * 4;
        encoder.copyBufferToBuffer(source, first * pitch, staging, 0, (end - first) * pitch);
        return staging;
    }

    private noteRgbaRead(start: number, endRow: number) {
        const frame = this.stats.presentedFrames;
        const recent = this.recentRgbaReads, previous = recent.get(start);
        if (previous?.frame === frame && previous.endRow === endRow) return;
        const consecutive = previous && frame - previous.frame === 1 && previous.endRow === endRow;
        const hits = consecutive ? Math.min(previous.hits + 1, rgbaReadbackWarmupFrames) : 1;
        recent.delete(start);
        recent.set(start, {frame, endRow, hits});
        if (recent.size > nativeColorReadHistory) recent.delete(recent.keys().next().value!);
    }

    private copyMappedRgba(source: Uint8Array, width: number, rows: number) {
        const pitch = drawWidth * 4, rowBytes = width * 4;
        const pixels = new Uint8Array(rows * rowBytes);
        for (let y = 0; y < rows; y++) pixels.set(source.subarray(y * pitch, y * pitch + rowBytes), y * rowBytes);
        return pixels;
    }

    private async mapNativeColorRows(snapshot: FramebufferSnapshot, firstRow: number, rows: number, rgbaWidth?: number) {
        const source = snapshot.buffer;
        if (!source || this.disposed) return;
        const pitch = drawWidth * (rgbaWidth ? 4 : 2);
        let staging: GPUBuffer | undefined;
        if (rgbaWidth) staging = this.acquireSnapshotReadback();
        else {
            if (this.bulkColorReadback && this.bulkColorReadback.mapState !== 'unmapped') return;
            if (!this.bulkColorReadback) {
                this.bulkColorReadback = this.device.createBuffer({size: pitch * this.capacity,
                    usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST});
                this.stats.webgpuBufferCount++;
            }
            staging = this.bulkColorReadback;
        }
        if (!staging) return;
        const size = pitch * rows;
        const nativeBase = rgbaWidth ? 0 : drawWidth * this.capacity * 8;
        snapshot.keep();
        try {
            const encoder = this.device.createCommandEncoder();
            encoder.copyBufferToBuffer(source, nativeBase + firstRow * pitch, staging, 0, size);
            this.device.queue.submit([encoder.finish()]);
            await staging.mapAsync(GPUMapMode.READ, 0, size);
            if (staging.mapState !== 'mapped') return;
            try {
                const pixels = new Uint8Array(staging.getMappedRange(0, size));
                return rgbaWidth ? this.copyMappedRgba(pixels, rgbaWidth, rows) : pixels.slice();
            } finally { staging.unmap(); }
        } finally { snapshot.release(); }
    }

    private async mapPhysicalDepth(depth: DepthWrite, staging: GPUBuffer, size: number) {
        const {snapshot} = depth;
        snapshot.keep();
        try {
            const encoder = this.device.createCommandEncoder();
            const packed = this.decodeDepthRows(encoder, depth);
            encoder.copyBufferToBuffer(packed, 0, staging, 0, size);
            this.device.queue.submit([encoder.finish()]);
            await staging.mapAsync(GPUMapMode.READ, 0, size);
            if (staging.mapState !== 'mapped') return;
            try { return new Uint8Array(staging.getMappedRange(0, size)).slice(); }
            finally { staging.unmap(); }
        } finally { snapshot.release(); }
    }

    preparePitchedDownload(transfer: VramTransfer) {
        this.requestedPitchedDownload = {transfer, frame: this.stats.presentedFrames};
    }

    copyPitchedDownload(transfer: VramTransfer) {
        this.requestedPitchedDownload = undefined;
        this.notePitchedDownload(transfer);
        const {src, srcPitch, dst, dstPitch, widthBytes, height} = transfer;
        const end = src + (height - 1) * srcPitch + widthBytes;
        for (const {start, target, pending, nativePixels} of this.colorWrites.values()) {
            const rowBytes = target.width * target.bytes;
            if (!nativePixels || target.stride * target.bytes !== srcPitch || rowBytes === srcPitch ||
                src < start || end > pending.end || !this.memory.hasPendingVramWrite(start, pending)) continue;
            const delta = src - start, column = delta % srcPitch;
            if (column + widthBytes > rowBytes) continue;
            // Publish the exact transfer to RAM and keep the original snapshot
            // available to future drawing and CPU access to the framebuffer.
            const output = this.memory.getPointerU8Array(dst, (height - 1) * dstPitch + widthBytes);
            const offset = Math.floor(delta / srcPitch) * rowBytes + column;
            for (let y = 0; y < height; y++) {
                const row = offset + y * rowBytes;
                output.set(nativePixels.subarray(row, row + widthBytes), y * dstPitch);
            }
            return true;
        }
        return false;
    }

    private notePitchedDownload(transfer: VramTransfer) {
        const previous = this.pitchedDownload;
        const frame = this.stats.presentedFrames;
        // Wait for a repeated transfer before staging its next snapshot.
        const ready = !!previous && frame - previous.frame <= pitchedDownloadWindow && previous.transfer.src === transfer.src &&
            previous.transfer.srcPitch === transfer.srcPitch && previous.transfer.widthBytes === transfer.widthBytes &&
            previous.transfer.height === transfer.height;
        this.pitchedDownload = {transfer, frame, ready};
    }

    private stagePitchedColor(encoder: GPUCommandEncoder, source: GPUBuffer, target: ColorTarget, first: number, end: number) {
        if (target.format !== PixelFormat.RGBA_5650 || target.width !== drawWidth || target.stride <= target.width) return;
        // The GE barrier can identify the transfer before submitting the pending draws.
        const frame = this.stats.presentedFrames;
        const request = this.requestedPitchedDownload;
        const requested = request?.frame === frame ? request : undefined;
        const predicted = this.pitchedDownload;
        const download = requested ?? (predicted?.ready ? predicted : undefined);
        if (!download || frame - download.frame > pitchedDownloadWindow) return;
        const {transfer} = download;
        const rowBytes = target.width * target.bytes;
        const pitch = target.stride * target.bytes;
        const offset = transfer.src - (target.address + first * pitch);
        if (transfer.srcPitch !== pitch || offset < 0 || (offset % pitch) + transfer.widthBytes > rowBytes ||
            Math.floor(offset / pitch) + transfer.height > end - first) return;
        if (!this.pitchedColorReadback) {
            this.pitchedColorReadback = this.device.createBuffer({size: this.capacity * rowBytes,
                usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST});
            this.stats.webgpuBufferCount++;
        }
        const staging = this.pitchedColorReadback;
        if (staging.mapState !== 'unmapped') return;
        // The pack pass writes all native words consecutively. Reapply the
        // guest pitch when publishing the snapshot so padding stays in VRAM.
        encoder.copyBufferToBuffer(source, drawWidth * this.capacity * 8 + first * rowBytes,
            staging, 0, (end - first) * rowBytes);
        // Consume one prediction per observed transfer, even if more targets
        // are submitted before the next TRXKICK.
        this.requestedPitchedDownload = undefined;
        if (predicted) predicted.ready = false;
        return staging;
    }

    readback(): true | Promise<false> {
        if (this.smallDepth) {
            this.storeSmallDepth(this.smallDepth);
            this.smallDepth = undefined;
            this.depthStride = 0;
        }
        this.depthDrawCount = 0;
        if (this.stagedNoWrites) {
            this.stagedNoWrites = false;
            this.firstColorRow = this.capacity;
            this.endColorRow = 0;
            this.endColorColumn = 0;
            this.endPaddingRow = 0;
            this.depthStride = 0;
            this.endDepthRow = 0;
            this.endDepthColumn = 0;
            return true;
        }
        const snapshot = this.stagedSnapshot;
        this.stagedSnapshot = undefined;
        if (!snapshot) return this.readMapped();
        const nativeColor = this.stagedNativeColor;
        this.stagedNativeColor = undefined;
        const nativeReady = this.storeSnapshot(snapshot, nativeColor);
        if (nativeColor && nativeColor === this.pitchedColorReadback && nativeReady) {
            return nativeReady.then((): false => false);
        }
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
        return this.depthStride ? Math.min(this.endDepthRow, Math.floor((Memory.EDRAM_SIZE - this.depthOffset) / (this.depthStride * 2))) : 0;
    }

    private storeSnapshot(snapshot: FramebufferSnapshot, nativeColor?: GPUBuffer) {
        const color = this.colorWriteRows();
        let nativeReady: Promise<void> | undefined;
        if (color) {
            this.surface.write = this.storeColor(color.target, snapshot, color.first, color.end, color.supersedes, nativeColor);
            const {start, pending, nativeReady: ready} = this.surface.write;
            nativeReady = ready;
            const {stride, width, bytes} = color.target;
            this.invalidateScanout(start, pending.end, this.surface, stride * bytes,
                Math.min(width, this.endColorColumn || width) * bytes);
            const valid = this.validColorRows;
            this.surface.scanoutValid = color.target.rows >= drawHeight && (!valid || (valid.first === 0 && valid.end >= drawHeight));
            this.surface.scanoutDirty = true;
        }
        this.firstColorRow = this.capacity;
        this.endColorRow = 0;
        this.endColorColumn = 0;
        this.endPaddingRow = 0;
        if (this.depthStride) {
            snapshot.prefetchedDepth = this.depthSurface.probes?.submitted();
            this.storeDepth(this.depthOffset, this.depthStride, snapshot);
        }
        this.depthStride = 0;
        this.endDepthRow = 0;
        this.endDepthColumn = 0;
        snapshot.release();
        return nativeReady;
    }

    private storeColor(target: ColorTarget, snapshot: FramebufferSnapshot, firstRow: number, endRow: number,
                       supersedes?: ColorWrite, nativeColor?: GPUBuffer) {
        const {address, stride, width, bytes, format} = target;
        const pitch = stride * bytes;
        const start = address + firstRow * pitch;
        const rowBytes = width * bytes;
        const rows = endRow - firstRow;
        const size = (rows - 1) * pitch + rowBytes;
        const stagedRgba = !!nativeColor && this.snapshotReadbacks.includes(nativeColor);
        const nativeSize = rows * (stagedRgba ? drawWidth * 4 : rowBytes);
        const nativeReady = nativeColor?.mapAsync(GPUMapMode.READ, 0, nativeSize).then(() => {
            if (nativeColor.mapState !== 'mapped') return;
            try {
                const pixels = new Uint8Array(nativeColor.getMappedRange(0, nativeSize));
                write.nativePixels = stagedRgba ? this.copyMappedRgba(pixels, width, rows) : pixels.slice();
            } finally { nativeColor.unmap(); }
        }, () => { /* The synchronous readback can still supply the pixels. */ });
        const copyToVram = snapshot.retain((destination, data) => {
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
        });
        // The snapshot belongs to the pending VRAM write, even if the GE
        // rebinds this address with a different format or evicts the surface.
        const writes = this.colorWrites;
        // A game can DMA a full LCD page to RAM for display. Keep the full
        // pitch for sampling, but let CLUT loads below the last wide HUD
        // draw read untouched padding even if this page never scans out.
        const dirtyRowBytes = width === stride && width === drawWidth && this.endPaddingRow < endRow &&
            (target.rows === drawHeight || this.displayAddresses.includes(address)) ? lcdWidth * bytes : undefined;
        const paddingDirtyEnd = dirtyRowBytes ? address + this.endPaddingRow * pitch : undefined;
        const pending = this.memory.deferVramWrite(start, size, pitch, destination => {
            writes.delete(pending);
            const nativePixels = write.nativePixels;
            if (destination && nativePixels) {
                if (pitch === rowBytes) destination.set(nativePixels);
                else for (let row = 0; row < rows; row++) {
                    const offset = row * rowBytes;
                    destination.set(nativePixels.subarray(offset, offset + rowBytes), row * pitch);
                }
            }
            copyToVram(nativePixels ? undefined : destination);
        }, start, {supersedes, dirtyRowBytes, paddingDirtyEnd, writtenRowBytes: width * bytes,
            replaceOverlaps: !!this.restoreRGBA && !!snapshot.buffer &&
                (width === stride || format === PixelFormat.RGBA_8888 || format === PixelFormat.RGBA_5650)});
        const write: ColorWrite = {target, start, pending, snapshot, firstRow, endRow, nativeReady};
        if (snapshot.buffer && this.smallNativeColorSize(target, firstRow, endRow)) {
            pending.prepareRead = (_physical, length) => {
                if (length !== 2) return;
                this.recentNativeColorReads.delete(start);
                this.recentNativeColorReads.set(start, this.stats.presentedFrames);
                if (this.recentNativeColorReads.size > nativeColorReadHistory) {
                    this.recentNativeColorReads.delete(this.recentNativeColorReads.keys().next().value!);
                }
                return nativeReady;
            };
        } else if (this.webKit && snapshot.buffer && format === PixelFormat.RGBA_5650 &&
            width === drawWidth && stride === width && rows >= minBulkColorRows) {
            // A bulk GE barrier can await the packed rows without converting
            // the WebGPU drawing buffer through a second canvas.
            let bulkReady: Promise<void> | undefined;
            pending.prepareRead = (_physical, length) => {
                if (length < pitch * minBulkColorRows || write.nativePixels) return;
                return bulkReady ??= this.mapNativeColorRows(snapshot, firstRow, rows).then(pixels => {
                    write.nativePixels = pixels;
                }, () => { /* Keep the synchronous snapshot path on mapping failure. */ });
            };
        } else if (snapshot.buffer && bytes === 4) {
            const probes = this.surface?.probes;
            const prefetched = probes?.submitted();
            const mapRgba = this.canMapRgbaColor(target, firstRow, endRow);
            let bulkReady: Promise<void> | undefined;
            if (prefetched || mapRgba) pending.prepareRead = (physical, length) => {
                const offset = physical - start;
                if (offset < 0 || offset + length > size || offset % pitch + length > rowBytes) return;
                if (mapRgba && length === 2) {
                    this.noteRgbaRead(start, endRow);
                    if (write.nativePixels) return;
                    return nativeReady ?? (bulkReady ??= this.mapNativeColorRows(snapshot, firstRow, rows, width).then(pixels => {
                        write.nativePixels = pixels;
                    }, () => { /* The synchronous readback can still supply the pixels. */ }));
                }
                if (length === 1 || (length === 4 && !(physical & 3))) {
                    return prefetched?.waitForRow(firstRow + Math.floor(offset / pitch));
                }
            };
            let probed = false;
            pending.readColor = (physical, size) => {
                if (write.nativePixels) return;
                const offset = physical - start;
                const x = (offset % pitch) >>> 2, y = firstRow + Math.floor(offset / pitch);
                if (probes && x < width) {
                    probes.remember(y);
                    this.recentColorProbe = {address, row: y};
                    const word = prefetched?.read(x, y);
                    if (word !== undefined) return size === 4 ? word : (word >>> ((offset & 3) * 8)) & 255;
                }
                // At most one synchronous canvas probe per pending write.
                if (probed) return;
                probed = true;
                return snapshot.readColor(x, y, size === 1 ? offset & 3 : undefined);
            };
        }
        if (snapshot.buffer) writes.set(pending, write);
        return write;
    }

    private storeDepth(offset: number, stride: number, snapshot: FramebufferSnapshot) {
        const memory = this.memory;
        const width = Math.min(drawWidth, stride);
        let rows = this.depthRows;
        if (!width || !rows) return;
        // Depth words use the deswizzled eDRAM mirror.
        const address = Memory.DEFAULT_FRAME_ADDRESS + Memory.EDRAM_SIZE * 3 + offset;
        const rowBytes = stride * 2;
        const translation = memory.vramTranslation;
        if (snapshot.buffer && stride === drawWidth && translation && offset % translation && !(offset % 32)) {
            // Shifted rows leave gaps in the first and last translated blocks.
            // Keep the older snapshot resident for the bytes around those gaps.
            this.storeShiftedDepth(snapshot, rows);
            return;
        }
        const aligned = stride === width && translation > 0 && !(offset % translation) &&
            (!!snapshot.buffer || this.depthWidth(address, stride) < width);
        if (aligned && !(rowBytes % 32) && !(translation % rowBytes)) {
            const tail = rows % (translation / rowBytes);
            if (tail) {
                rows -= tail;
                this.storeDepthTail(snapshot, address, stride, rows, tail);
                if (!rows) return;
            }
        }
        const range = memory.vramMappedRange(address, (rows - 1) * rowBytes + width * 2);
        const replace = aligned && !((rows * rowBytes) % translation);
        const depth = replace && snapshot.buffer && this.decodeDepth && range.start === Memory.DEFAULT_FRAME_ADDRESS + offset &&
            !(stride & 15) && !(rows & 7) && range.size <= drawWidth * this.capacity * 4
            ? {base: range.start, stride, rows, snapshot, translation} : undefined;
        if (replace && range.size !== rows * rowBytes) {
            // Mirror 3 swaps the two halves of each bank. A partial bank
            // can leave live color data in the gap between physical runs.
            const half = memory.vramMappedRange(address, 1).size / 2;
            if (half % rowBytes === 0) {
                for (let first = 0; first < rows;) {
                    const source = address + first * rowBytes;
                    const remaining = (rows - first) * rowBytes;
                    const whole = source % (half * 2) === 0 ? remaining - remaining % (half * 2) : 0;
                    const start = memory.mapVramAddress(source) & ~((whole ? half * 2 : translation) - 1);
                    const size = whole || Math.min(remaining, half - source % half);
                    const end = first + size / rowBytes;
                    this.storeDepthSpan(snapshot, address, stride, first, end, start, size, true, depth);
                    first = end;
                }
                return;
            }
        }
        const full = replace && range.size === rows * rowBytes;
        this.storeDepthSpan(snapshot, address, stride, 0, rows, range.start, range.size, full, full ? depth : undefined);
    }

    private storeShiftedDepth(snapshot: FramebufferSnapshot, rows: number) {
        const {address, start, runs} = this.mapDepthRect({left: 0, top: 0, right: drawWidth, bottom: rows}, drawWidth);
        let next = 0;
        while (next < runs.length) {
            const first = next;
            const low = runs[first].physical;
            let high = low;
            do {
                high += runs[next++].count;
            } while (next < runs.length && runs[next].physical === high);
            const last = next;
            const begin = start + low * 2, size = (high - low) * 2;
            this.invalidateScanout(begin, begin + size);
            const copy = snapshot.retainDepth((destination, data) => {
                const words = new Uint16Array(destination.buffer, destination.byteOffset, size / 2);
                for (let i = first; i < last; i++) {
                    const {source, physical, count} = runs[i];
                    const offset = physical - low;
                    for (let j = 0; j < count; j++) words[offset + j] = data[source + j];
                }
            });
            this.memory.deferVramWrite(begin, size, size, copy, address, {writtenRowBytes: size, replaceOverlaps: true});
        }
    }

    // Mirror 3 interleaves 16-pixel runs from the two halves of a bank.
    // For whole rows in each half, a 32-pixel-aligned scissor leaves a
    // contiguous suffix in every physical row, usable by color textures.
    private depthWidth(address: number, stride: number) {
        const width = Math.min(drawWidth, stride);
        const translation = this.memory.vramTranslation;
        const right = this.endDepthColumn;
        return right > 0 && right < width && !(right % 32) && width === stride &&
            translation && !(translation % (stride * 4)) && !(address % translation) ? right : width;
    }

    // Mirror 3 scatters a partial translation block into 32-byte runs.
    // Replace only those runs so the gaps can keep their previous GPU owner.
    private storeDepthTail(snapshot: FramebufferSnapshot, address: number, stride: number, first: number, rows: number) {
        const memory = this.memory;
        const source = address + first * stride * 2;
        const base = memory.mapVramAddress(source) & -memory.vramTranslation;
        const samples: number[] = [];
        const width = this.depthWidth(address, stride);
        for (let y = 0; y < rows; y++) {
            for (let x = 0; x < width; x += 16) {
                const physical = memory.mapVramAddress(source + (y * stride + x) * 2);
                samples[(physical - base) / 32] = (first + y) * drawWidth + x;
            }
        }
        for (let i = 0; i < samples.length;) {
            const low = i++;
            if (samples[low] === undefined) continue;
            while (samples[i] !== undefined) i++;
            const start = base + low * 32, size = (i - low) * 32;
            this.invalidateScanout(start, start + size);
            const copy = snapshot.retainDepth((destination, data) => {
                const words = new Uint16Array(destination.buffer, destination.byteOffset, size / 2);
                for (let j = 0; j < words.length; j += 16) {
                    const sample = samples[low + j / 16];
                    for (let n = 0; n < 16; n++) words[j + n] = data[sample + n];
                }
            });
            memory.deferVramWrite(start, size, size, copy, source, {writtenRowBytes: size, replaceOverlaps: true});
        }
    }

    private storeDepthSpan(snapshot: FramebufferSnapshot, address: number, stride: number, first: number, end: number,
                           start: number, size: number, replace: boolean, depth?: DepthWrite) {
        const memory = this.memory;
        const width = this.depthWidth(address, stride);
        const partial = width < Math.min(drawWidth, stride);
        const rowBytes = stride * 2, pitch = partial ? rowBytes * 2 : rowBytes;
        const writtenRowBytes = partial ? width * 4 : rowBytes;
        this.invalidateScanout(start, start + size);
        const copyDepth = snapshot.retainDepth((destination, data) => {
            for (let y = first; y < end; y++) {
                for (let x = 0; x < width;) {
                    const virtual = address + y * rowBytes + x * 2;
                    const run = memory.vramContiguousBytes(virtual, (width - x) * 2) / 2;
                    let physical = memory.mapVramAddress(virtual) - start;
                    for (let n = 0; n < run; n++, physical += 2) {
                        const z = data[y * drawWidth + x + n];
                        destination[physical] = z;
                        destination[physical + 1] = z >>> 8;
                    }
                    x += run;
                }
            }
        });
        let mappedDepth: Uint8Array | undefined;
        let depthReady: Promise<void> | undefined;
        const pending = memory.deferVramWrite(start, size, pitch, destination => {
            if (depth) this.depthWrites.delete(pending);
            if (destination && depth && !partial && first === 0) {
                const packed = mappedDepth ?? snapshot.prefetchedDepth?.physicalDepth?.();
                if (packed?.byteLength === destination.byteLength) {
                    try { destination.set(packed); }
                    finally { copyDepth(); }
                    return;
                }
            }
            copyDepth(destination);
        }, address + first * rowBytes, replace ? {writtenRowBytes, replaceOverlaps: true} : undefined);
        if (depth) {
            this.depthWrites.set(pending, depth);
            const clear = this.depthClear;
            const plane = this.depthSurface;
            const prefetched = snapshot.prefetchedDepth;
            const clearValue = (x: number, y: number) =>
                clear && x >= clear.left && x < clear.right && y >= clear.top && y < clear.bottom ? clear.value : undefined;
            const canMapDepth = !this.webKit && !partial && stride === drawWidth && first === 0 && end === depth.rows &&
                start === depth.base && size === end * rowBytes;
            if (prefetched || canMapDepth) pending.prepareRead = (physical, length) => {
                if (length !== 2 || (physical & 1) || physical < start || physical + length > start + size) return;
                const sample = depthSampleIndex(physical - depth.base, depth.translation);
                const y = Math.floor(sample / stride);
                if (clearValue(sample % stride, y) !== undefined) return;
                if (prefetched) return prefetched.waitForRow(y);
                if (mappedDepth || this.disposed) return;
                if (depthReady) return depthReady;
                const staging = this.acquireSnapshotReadback();
                if (!staging) return;
                // A visibility check can read two distant parts of the same plane.
                // Publish this bank in VRAM order and let the next check read it locally.
                return depthReady = this.mapPhysicalDepth(depth, staging, size).then(pixels => {
                    mappedDepth = pixels;
                }, () => { /* Keep the synchronous probe on mapping failure. */ });
            };
            pending.readHalfword = physical => {
                const sample = depthSampleIndex(physical - depth.base, depth.translation);
                const x = sample % stride, y = Math.floor(sample / stride);
                const known = clearValue(x, y);
                if (known !== undefined) return known;
                // A late CPU read can still use its snapshot after this
                // attachment has been reassigned to another depth target.
                if (!this.disposed && plane.stride === stride && plane.offset === depth.base - Memory.DEFAULT_FRAME_ADDRESS) {
                    (plane.probes ??= new SnapshotRowProbeCache(this.device, this.stats, drawWidth, this.capacity)).remember(y);
                }
                // Materialize the mapped plane once. Resolving each halfword
                // separately would keep bouncing between CPU and GE workers.
                if (!mappedDepth && !prefetched?.pixels() && !prefetched?.physicalDepth?.()) return snapshot.readDepth(x, y);
            };
        }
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
        for (const plane of [this.depthSurface, ...this.spareDepths]) {
            plane.probes?.dispose();
            plane.texture.destroy();
        }
        this.previousColor.destroy();
        this.previousDepth.destroy();
        this.packed.destroy();
        this.mapped.destroy();
        this.packRows.destroy();
        this.stats.webgpuBufferCount -= 3;
        if (this.stripReadback) {
            this.stripReadback.destroy();
            this.stats.webgpuBufferCount--;
        }
        if (this.transferReadback) {
            this.transferReadback.destroy();
            this.stats.webgpuBufferCount--;
        }
        if (this.bulkColorReadback) {
            this.bulkColorReadback.destroy();
            this.stats.webgpuBufferCount--;
        }
        for (const buffer of this.snapshotReadbacks) buffer.destroy();
        this.stats.webgpuBufferCount -= this.snapshotReadbacks.length;
        for (const buffer of this.nativeColorReadbacks) buffer.destroy();
        this.stats.webgpuBufferCount -= this.nativeColorReadbacks.length;
        if (this.pitchedColorReadback) {
            this.pitchedColorReadback.destroy();
            this.stats.webgpuBufferCount--;
        }
        if (this.depthMask) {
            this.depthMask.buffer.destroy();
            this.stats.webgpuBufferCount--;
        }
        if (this.decodedPixels) {
            this.decodedPixels.destroy();
            this.stats.webgpuBufferCount--;
        }
        for (const restore of [this.colorRestore, this.earlyColorRestore]) {
            if (!restore) continue;
            restore.pixels.destroy();
            restore.rows.destroy();
            restore.unusedStencil.destroy();
            this.stats.webgpuBufferCount -= 3;
        }
    }
}
