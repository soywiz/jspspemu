import {GPUTextureUsage} from './flags';
import {ShaderProfiler} from './shader_profiler';
import "../../../emu/global";
import {GpuState, Color, ColorEnum, NumericEnum, VertexInfo, PrimitiveType,
    GuBlendingEquation, ShadingModelEnum, StencilOperationEnum, TestFunctionEnum, TextureLevelMode,
    TextureEffect, TextureMapMode, TextureProjectionMapMode, GuBlendingFactor, renderHeight, TextureState, WrapMode} from '../gpu_state';
import {GpuStats} from '../gpu_stats';
import {isProjectedStripReduction, type VramTransfer} from '../gpu_transfer';
import {geColorPlane, immediateColorFogOffset, immediateVertexStride} from '../gpu_immediate';
import {GpuOpCodes as Op} from '../gpu_opcodes';
import {TextureHandler} from './texture';
import type {ReconstructionRegion, TextureScaling} from './texture_scaler';
import {Signal0} from "../../../global/utils";
import {mat4, MAT4_3_IDX} from "../../../global/math";
import {BatchesTransfer, batchState, DisplayFrameState, getResidentTexture, maxTexturePlaneTriangles, OptimizedBatchTransfer, OptimizedDrawBufferTransfer, readVertexComponent,
    isDisjointScreenGrid, isFilteredMipStrip, readVertexNormal, SpriteExpander, writeTriangleIndices} from "../gpu_vertex";
import {MorphVertexBuffer} from "../gpu_morph";
import {ProjectedSpriteBuffer, SpriteTexturePlaneBuffer, spriteTexturePlaneWords} from "../gpu_sprite";
import {classifyPatchBounds, ClipVolume, clipPrimitives, GeClipCache, projectLines, projectTriangles} from '../gpu_clipping';
import {rasterizeFlatRectangle, rasterizeThroughLines, rasterizeThroughTriangles, TriangleFog} from '../gpu_patch_raster';
import {addFloat24ViewportCenter, geMatrixDot, gePositionTransform, geReciprocal, GeTriangleSetup, geTriangleSetup, multiplyGeMatrices, truncateFloat24} from "../gpu_math";
import {Memory} from "../../memory";
import type {DisplayFrameBuffer} from "../../display";
import {PixelConverter, PixelFormat} from "../../pixelformat";
import {Commands, Clear, defaultFastBlend16Bit, expandStencilBits, nativeColorBlend, pipelineState, PipelineState, Rect, rgbWriteMask, stencilReference} from './commands';
import {Framebuffer, drawWidth, drawHeight, groupScreenTiles, lcdWidth, ResidentFramebufferTexture} from './framebuffer';
import {PresentationFilter, presentationSize, type PresentationRenderSize, type PresentationSettings} from './presentation';
import {Effect, primitiveIndexFeature, texturePlaneWords} from './shaders';
import {joinUvStrips, packTriangleList} from './strips';
import {packAdditiveSpriteTaps} from './sprite_taps';
import {LazyFramebufferReadback} from './readback';

const rasterPixelLimit = drawWidth * drawHeight * 2;
const minPatchStripIndices = 96;

function spriteReconstructionRegion(input: Uint8Array, format: VertexInfo, planes: Int32Array,
                                    texture: TextureState): ReconstructionRegion | undefined {
    if (format.texture !== NumericEnum.Short || texture.wrapU !== WrapMode.Clamp || texture.wrapV !== WrapMode.Clamp) return;
    const {sampledWidth: width, sampledHeight: height} = texture.mipmap;
    const view = new DataView(input.buffer, input.byteOffset, input.byteLength);
    let x = width, y = height, endX = 0, endY = 0;
    // Match the aligned sprite bounds in the vertex shader. With a valid
    // interpolation plane the fragment shader clamps every sample to the sprite.
    for (let first = 0, plane = 0; first < input.length; first += 4 * format.size, plane += spriteTexturePlaneWords) {
        const second = first + format.size;
        const a = first + format.positionOffset, b = second + format.positionOffset;
        const ax = readVertexComponent(view, a, format.position);
        const ay = readVertexComponent(view, a + format.positionSize, format.position);
        const bx = readVertexComponent(view, b, format.position);
        const by = readVertexComponent(view, b + format.positionSize, format.position);
        if (!planes[plane + 4] || !(ax < bx && ay < by) || !Number.isInteger(ax) || !Number.isInteger(ay) ||
            !Number.isInteger(bx) || !Number.isInteger(by)) return;
        const ta = first + format.textureOffset, tb = second + format.textureOffset;
        const u0 = view.getUint16(ta, true), u1 = view.getUint16(tb, true);
        const v0 = view.getUint16(ta + 2, true), v1 = view.getUint16(tb + 2, true);
        if (u0 === u1 || v0 === v1) return;
        x = Math.min(x, u0, u1);
        y = Math.min(y, v0, v1);
        endX = Math.max(endX, u0, u1);
        endY = Math.max(endY, v0, v1);
    }
    if (endX > width || endY > height || x >= endX || y >= endY) return;
    x = Math.max(0, x - 2);
    y = Math.max(0, y - 2);
    endX = Math.min(width, endX + 2);
    endY = Math.min(height, endY + 2);
    if ((endX - x) * (endY - y) * 4 < width * height * 3) return {x, y, endX, endY};
}

interface TexturePlanePoint {
    x: number;
    y: number;
    s: number;
    t: number;
    q: number;
}

interface RasterizedPrimitiveBatch {
    pixels: Uint8Array;
    indices: Uint32Array;
    primitive: PrimitiveType.Points | PrimitiveType.Triangles;
    lineEnds?: number[];
    includesFog?: boolean;
}

// WebGPU has no triangle fan and uses the first vertex for flat attributes.
// Expand connected primitives and rotate triangles without changing winding.
// A caller that supplies scratch consumes the returned indices before the next conversion.
export function primitiveIndices(type: PrimitiveType, indices: Uint32Array, flat: boolean, scratch?: Uint32Array) {
    if (type === PrimitiveType.LineStrip || (type === PrimitiveType.Lines && flat)) {
        const step = type === PrimitiveType.LineStrip ? 1 : 2;
        const length = Math.max(0, Math.floor((indices.length + step - 2) / step)) * 2;
        const result = scratch && scratch.length >= length ? scratch.subarray(0, length) : new Uint32Array(length);
        for (let i = 0, j = 0; i + 1 < indices.length; i += step) {
            result[j++] = indices[i + Number(flat)];
            result[j++] = indices[i + Number(!flat)];
        }
        return result;
    }
    if (type !== PrimitiveType.TriangleFan && type !== PrimitiveType.TriangleStrip &&
        !(flat && type === PrimitiveType.Triangles)) return indices;
    const strip = type === PrimitiveType.TriangleStrip, fan = type === PrimitiveType.TriangleFan;
    const step = strip || fan ? 1 : 3;
    const count = step === 3 ? Math.floor(indices.length / 3) : Math.max(0, indices.length - 2);
    const length = count * 3;
    const result = scratch && scratch.length >= length ? scratch.subarray(0, length) : new Uint32Array(length);
    let start = 0;
    for (let i = 0; i + 2 < indices.length; i += step) {
        const a = indices[fan ? 0 : i], b = indices[i + 1], c = indices[i + 2];
        // Strip connectors affect winding but produce no pixels. Skip their draws and framebuffer copies.
        if (a === b || b === c || a === c) continue;
        const reversed = strip && (i & 1);
        const first = reversed ? b : a, second = reversed ? a : b;
        result[start] = flat ? c : first;
        result[start + 1] = flat ? first : second;
        result[start + 2] = flat ? second : c;
        start += 3;
    }
    return start === result.length ? result : result.subarray(0, start);
}

// Through vertices with integer XY reach the rasterizer without projection.
// Split a short strip only when a triangle may read a pixel written earlier
// in this group. Limit the quadratic separating-axis test to 64 triangles.
function drawThroughStrip(input: Uint8Array, format: VertexInfo, elements: Uint32Array,
                          draw: (start: number, count: number) => void) {
    const view = new DataView(input.buffer, input.byteOffset, input.byteLength);
    const xy = new Int16Array(elements.length * 2);
    for (let i = 0; i < elements.length; i++) {
        const pos = elements[i] * format.size + format.positionOffset;
        if (pos + 4 > view.byteLength) return false;
        xy[i * 2] = view.getInt16(pos, true);
        xy[i * 2 + 1] = view.getInt16(pos + 2, true);
    }
    // The top-left rule lets neighbours share an edge. A separating edge
    // must put the opposite vertex strictly on the inside of its triangle.
    const separates = (a: number, b: number, c: number, other: number) => {
        const x = xy[a], y = xy[a + 1], dx = xy[b] - x, dy = xy[b + 1] - y;
        const sign = Math.sign(dx * (xy[c + 1] - y) - dy * (xy[c] - x));
        if (!sign) return false;
        for (let i = other; i < other + 6; i += 2) {
            if (sign * (dx * (xy[i + 1] - y) - dy * (xy[i] - x)) > 0) return false;
        }
        return true;
    };
    const outside = (a: number, b: number) => separates(a, a + 2, a + 4, b) ||
        separates(a + 2, a + 4, a, b) || separates(a + 4, a, a + 2, b);
    let start = 0;
    for (let i = 6; i < xy.length; i += 6) {
        for (let j = start; j < i; j += 6) {
            if (outside(i, j) || outside(j, i)) continue;
            draw(start / 2, (i - start) / 2);
            start = i;
            break;
        }
    }
    draw(start / 2, (xy.length - start) / 2);
    return true;
}

// joinTriangleStrip joins independent runs with the last and next vertex.
// Only this layout lets the vertex shader address each quartet by vertex ID.
function quadStrips(indices: Uint32Array) {
    if (indices.length < 4 || (indices.length + 2) % 6 !== 0) return false;
    for (let i = 0, v = 0; i < indices.length; i += 6, v += 4) {
        if (indices[i] !== v || indices[i + 1] !== v + 1 || indices[i + 2] !== v + 2 || indices[i + 3] !== v + 3) return false;
        if (i && (indices[i - 2] !== v - 1 || indices[i - 1] !== v)) return false;
    }
    return true;
}

// A panel edge can be split into several strips. Clamp only its exterior
// so that bilinear filtering still crosses continuous interior joins.
function panelBounds(input: Uint8Array, format: VertexInfo, indices: Uint32Array, texture: TextureState) {
    const {sampledWidth: width, sampledHeight: height} = texture.mipmap;
    const view = new DataView(input.buffer, input.byteOffset, input.byteLength);
    const last = indices[indices.length - 1] * format.size;
    if (last + format.size > input.byteLength) return;
    const axis = (component: number, size: number) => {
        const pos = (base: number) => Math.trunc(readVertexComponent(view,
            base + format.positionOffset + component * format.positionSize, format.position) * 16) / 16;
        const uv = (base: number) => readVertexComponent(view,
            base + format.textureOffset + component * format.textureSize, format.texture, true);
        const start = pos(0), end = pos(last), from = uv(0), to = uv(last);
        const lo = Math.min(from, to), hi = Math.max(from, to);
        if (!Number.isInteger(start) || !Number.isInteger(end) || start === end ||
            !Number.isInteger(lo) || !Number.isInteger(hi) || lo < 0 || hi > size || lo === hi) return;
        // Corners map 1:1. A one-texel border may stretch across the other axis.
        const step = (end - start) / (to - from);
        if (size !== 1 && Math.abs(step) !== 1) return;
        for (let base = format.size; base < last; base += format.size) {
            const t = uv(base);
            if (t < lo || t > hi || !Number.isInteger(t) || pos(base) !== start + (t - from) * step) return;
        }
        return {lo, hi};
    };
    const x = axis(0, width);
    if (!x) return;
    const y = axis(1, height);
    if (!y || (x.hi - x.lo === width && y.hi - y.lo === height)) return;
    return {x, y};
}

export function scaledQuadSampling(input: Uint8Array, format: VertexInfo, indices: Uint32Array,
                                   texture: TextureState, primitive: PrimitiveType) {
    const fan = primitive === PrimitiveType.TriangleFan;
    if (indices.length !== 4 || (!fan && primitive !== PrimitiveType.TriangleStrip) ||
        texture.mipmapMaxLevel || format.texture === NumericEnum.Byte) return;
    const {textureWidth: width, rowStride, address, sampledWidth, sampledHeight} = texture.mipmap;
    const atlas = texture.hasClut && texture.wrapU === WrapMode.Clamp && texture.wrapV === WrapMode.Clamp;
    const slice = width < rowStride && Memory.isVramAddress(address) && texture.wrapU === WrapMode.Repeat &&
        !texture.swizzled && !texture.hasClut;
    if (!atlas && (fan || !slice)) return;
    if (fan && indices.some(index => (index + 1) * format.size > input.byteLength)) return;
    const view = new DataView(input.buffer, input.byteOffset, input.byteLength);
    const corner = (index: number) => {
        const base = indices[index] * format.size;
        const x = readVertexComponent(view, base + format.positionOffset, format.position);
        const y = readVertexComponent(view, base + format.positionOffset + format.positionSize, format.position);
        const u = readVertexComponent(view, base + format.textureOffset, format.texture, true);
        const v = readVertexComponent(view, base + format.textureOffset + format.textureSize, format.texture, true);
        return {x, y, u, v};
    };
    const a = corner(0);
    let b = corner(1), c = corner(2), d = corner(3);
    // A fan walks the perimeter. Use the same corner order as a strip.
    if (fan) {
        if (a.x === b.x) [b, c, d] = [d, b, c];
        else [c, d] = [d, c];
    }
    if (a.x !== c.x || b.x !== d.x || a.y !== b.y || c.y !== d.y || a.u !== c.u || b.u !== d.u ||
        !Number.isInteger(a.x) || !Number.isInteger(b.x) || Math.min(a.u, b.u) < 0) return;
    const span = Math.abs(b.x - a.x), extent = Math.abs(b.u - a.u);
    if (atlas) {
        // A 1:1 tile samples exactly at texel centers on PSP, even when
        // mirrored. Extra host samples must not blend unrelated atlas cells.
        const height = Math.abs(c.y - a.y);
        if (!span || !height || a.v !== b.v || c.v !== d.v || !Number.isInteger(a.y) || !Number.isInteger(c.y) ||
            !Number.isInteger(a.u) || !Number.isInteger(a.v) || span !== extent ||
            height !== Math.abs(c.v - a.v) || Math.max(a.u, b.u) > sampledWidth ||
            Math.min(a.v, c.v) < 0 || Math.max(a.v, c.v) > sampledHeight ||
            (span === sampledWidth && height === sampledHeight)) return;
        return {pixelMapped: true, x: Math.min(a.u, b.u), y: Math.min(a.v, c.v),
            endX: Math.max(a.u, b.u), endY: Math.max(a.v, c.v)};
    }
    // A through quad can address a narrow framebuffer slice by advancing
    // both the texture pointer and U by a whole texture width.
    if (span <= width && extent === width && a.u % width === 0) return {sliceEnd: Math.max(a.u, b.u) / width};
}

// A joined palette grid can carry unrelated UVs on degenerate connectors.
// Check the visible triangles so a 1:1 background keeps its native texel
// colors even at the extra host samples next to a transparent palette entry.
function pixelMappedPaletteGrid(input: Uint8Array, format: VertexInfo, indices: Uint32Array, texture: TextureState) {
    if (indices.length <= 4 || indices.length > 128 || texture.mipmapMaxLevel || !texture.hasClut || !texture.hasAlpha ||
        texture.wrapU !== WrapMode.Clamp || texture.wrapV !== WrapMode.Clamp ||
        format.position < NumericEnum.Short || format.texture < NumericEnum.Short) return false;
    const {sampledWidth, sampledHeight} = texture.mipmap;
    const view = new DataView(input.buffer, input.byteOffset, input.byteLength);
    type Corner = {x: number; y: number; dx: number; dy: number};
    let a: Corner | undefined, b: Corner | undefined;
    let visible = false;
    for (const index of indices) {
        const base = index * format.size;
        if (base + format.size > input.byteLength) return false;
        const position = base + format.positionOffset, uv = base + format.textureOffset;
        const x = readVertexComponent(view, position, format.position);
        const y = readVertexComponent(view, position + format.positionSize, format.position);
        const u = readVertexComponent(view, uv, format.texture, true);
        const v = readVertexComponent(view, uv + format.textureSize, format.texture, true);
        if (!Number.isInteger(x) || !Number.isInteger(y) || !Number.isInteger(u) || !Number.isInteger(v) ||
            u < 0 || u > sampledWidth || v < 0 || v > sampledHeight) return false;
        const dx = x - u, dy = y - v;
        if (a && b && (b.x - a.x) * (y - a.y) !== (b.y - a.y) * (x - a.x)) {
            if (dx !== a.dx || dx !== b.dx || dy !== a.dy || dy !== b.dy) return false;
            visible = true;
        }
        a = b;
        b = {x, y, dx, dy};
    }
    return visible;
}

export function throughVertexBounds(view: DataView, format: VertexInfo, indices: Uint32Array, first: number, ratio: number,
                                    count = 6, points = false) {
    if (!count || first + count > indices.length || (format.position !== NumericEnum.Short && format.position !== NumericEnum.Float)) return;
    let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity;
    for (let i = first; i < first + count; i++) {
        const address = indices[i] * format.size + format.positionOffset;
        if (address + 2 * format.positionSize > view.byteLength) return;
        const x = Math.trunc(readVertexComponent(view, address, format.position) * 16) / 16;
        const y = Math.trunc(readVertexComponent(view, address + format.positionSize, format.position) * 16) / 16;
        if (!Number.isFinite(x) || !Number.isFinite(y)) return;
        left = Math.min(left, x);
        right = Math.max(right, x);
        top = Math.min(top, y);
        bottom = Math.max(bottom, y);
    }
    // Through points snap to the pixel center and cover the entire PSP pixel.
    if (points) return {left: Math.floor(left) * ratio, right: (Math.floor(right) + 1) * ratio,
        top: Math.floor(top) * ratio, bottom: (Math.floor(bottom) + 1) * ratio};
    return {left: Math.floor(left * ratio), right: Math.ceil(right * ratio),
        top: Math.floor(top * ratio), bottom: Math.ceil(bottom * ratio)};
}

export function clipWrappedSprite(rect: Rect, bounds: ReturnType<typeof throughVertexBounds>, dx: number, dy: number): Rect | undefined {
    if (!bounds) return rect;
    // Through sprites have zero raster bias. A right edge exactly on the
    // pitch cannot touch the first pixel of the next row.
    const x = Math.max(rect.x, bounds.left - dx), y = Math.max(rect.y, bounds.top + dy);
    const right = Math.min(rect.x + rect.width, bounds.right - dx);
    const bottom = Math.min(rect.y + rect.height, bounds.bottom + dy);
    if (right > x && bottom > y) return {x, y, width: right - x, height: bottom - y};
}

// Sprites which all fit before the pitch can share one scissor and stay in
// index order. A crossing sprite must be interleaved with the next row.
function unwrappedSpriteBounds(view: DataView, format: VertexInfo, indices: Uint32Array, ratio: number, pitch: number,
                               rect: Rect, feedback = false) {
    if (indices.length <= 6 || indices.length % 6) return;
    let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity;
    for (let i = 0; i < indices.length; i += 6) {
        const bounds = throughVertexBounds(view, format, indices, i, ratio);
        if (!bounds || bounds.right > pitch * ratio) return;
        // Offscreen sprites must not extend the dirty VRAM rows.
        const visible = clipWrappedSprite(rect, bounds, 0, 0);
        if (!visible) continue;
        // One destination copy is sufficient only if no sprite can sample a
        // pixel written by an earlier sprite. Check the entire preceding span.
        if (feedback && visible.x < right && visible.x + visible.width > left &&
            visible.y < bottom && visible.y + visible.height > top) return;
        left = Math.min(left, visible.x);
        right = Math.max(right, visible.x + visible.width);
        top = Math.min(top, visible.y);
        bottom = Math.max(bottom, visible.y + visible.height);
    }
    return {left, right, top, bottom};
}

export function clipProjectedSpriteRows(rect: Rect, vertices: ArrayBufferView, stride: number,
                                        scale: number, center: number, ratio: number, scaleX = 0, centerX = 0): Rect {
    if (!vertices.byteLength || stride < 8 || stride % 4 || vertices.byteLength % (stride * 4)) return rect;
    // ProjectedSpriteBuffer writes the snapped diagonal first. The other
    // two corners repeat its coordinates, even when the UVs rotate.
    const view = new DataView(vertices.buffer, vertices.byteOffset, vertices.byteLength);
    let top = Infinity, bottom = -Infinity, right = -Infinity;
    for (let i = 0; i < vertices.byteLength; i += stride * 4) {
        const a = (view.getFloat32(i + 4, true) * scale + center) * ratio;
        const b = (view.getFloat32(i + stride + 4, true) * scale + center) * ratio;
        top = Math.min(top, a, b);
        bottom = Math.max(bottom, a, b);
        right = Math.max(right, view.getFloat32(i, true) * scaleX, view.getFloat32(i + stride, true) * scaleX);
    }
    if (!Number.isFinite(top) || !Number.isFinite(bottom) || !Number.isFinite(right)) return rect;
    // Keep a host pixel on both sides for shader rounding.
    const y = Math.max(rect.y, Math.floor(top) - 1);
    const end = Math.min(rect.y + rect.height, Math.ceil(bottom) + 1);
    // An integer edge reconstructed from NDC may drift by a few ULPs.
    // The next sample is half a host pixel beyond that edge.
    const width = scaleX ? Math.min(rect.width, Math.ceil((right + centerX) * ratio - 0.125) - rect.x) : rect.width;
    return {...rect, y, width: Math.max(0, width), height: Math.max(0, end - y)};
}

// Adjacent upright sprites copy a complete LCD page in row-major order.
// Compare UVs to page-local positions. A second LCD page can start
// halfway along the framebuffer while still sampling from texel zero.
function copiesDisplay(input: Uint8Array, format: VertexInfo, pageX = 0) {
    const stride = format.size;
    if (format.position !== NumericEnum.Short || format.texture !== NumericEnum.Short ||
        input.byteLength % (4 * stride)) return false;
    const view = new DataView(input.buffer, input.byteOffset, input.byteLength);
    let left = 0, top = 0, bottom = 0, width = 0;
    for (let base = 0; base < input.byteLength; base += 4 * stride) {
        const pos = base + format.positionOffset, uv = base + format.textureOffset;
        const x = view.getInt16(pos, true) - pageX;
        if (x === 0 && left) {
            if (width && width !== left) return false;
            width = left;
            left = 0;
            top = bottom;
        }
        const right = view.getInt16(pos + stride, true) - pageX;
        const y = view.getInt16(pos + stride + 2, true);
        if (!left) bottom = y;
        if (right <= left || x !== left || bottom <= top || y !== bottom || view.getInt16(pos + 2, true) !== top ||
            view.getUint16(uv, true) !== left || view.getUint16(uv + 2, true) !== top ||
            view.getUint16(uv + stride, true) !== right || view.getUint16(uv + stride + 2, true) !== bottom) return false;
        left = right;
    }
    return bottom === drawHeight && (!width || width === left) && (left === lcdWidth || left === drawWidth);
}

// The GE can blit two LCD pages and a small effect along a wide pitch.
// Rebase a page or the strip at the end of the row. Keep the original
// coordinates for texture planes and dithering via the pixel origin.
function displayPageX(state: GpuState, batch: OptimizedBatchTransfer, vertices: Uint8Array, format: VertexInfo) {
    const stride = state.frameBuffer.width & 0x7fc;
    if (stride < 2 * lcdWidth || batch.primType !== PrimitiveType.Sprites || batch.immediate ||
        !state.vertex.transform2D || state.clearing || state.depthTest.enabled || state.stencil.enabled) return;
    format.setState(state);
    if (format.hasWeight || format.realMorphingVertexCount > 1 ||
        (format.position !== NumericEnum.Short && format.position !== NumericEnum.Float)) return;
    const view = new DataView(vertices.buffer, vertices.byteOffset + batch.dataLow, batch.dataHigh - batch.dataLow);
    let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity;
    for (let i = 0; i + format.size <= view.byteLength; i += format.size) {
        const x = readVertexComponent(view, i + format.positionOffset, format.position);
        const y = readVertexComponent(view, i + format.positionOffset + format.positionSize, format.position);
        left = Math.min(left, x);
        right = Math.max(right, x);
        top = Math.min(top, y);
        bottom = Math.max(bottom, y);
    }
    if (left < 0 || left % 8 || right > stride || top !== 0) return;
    if (right - left === lcdWidth && bottom === drawHeight) return left;
    if (left >= drawWidth && right === stride && right - left > 0 && right - left < lcdWidth &&
        bottom > 0 && bottom <= drawHeight && state.drawPixelFormat === PixelFormat.RGBA_5650) return left;
}

export function clipThroughSpriteRows(rect: Rect, vertices: ArrayBufferView, format: VertexInfo,
                                      indices: Uint32Array, ratio: number): Rect {
    const view = new DataView(vertices.buffer, vertices.byteOffset, vertices.byteLength);
    const bounds = throughVertexBounds(view, format, indices, 0, ratio);
    if (!bounds) return rect;
    // Include a half-pixel origin adjustment at high render scales.
    const y = Math.max(rect.y, bounds.top - Math.ceil(ratio / 2));
    const end = Math.min(rect.y + rect.height, bounds.bottom + 1);
    return {...rect, y, height: Math.max(0, end - y)};
}

// A single expanded through sprite has two triangles and no raster bias.
// Only cache a depth value when both triangles cover the same rectangle
// as the GE and every corner has exactly the same unsigned Z.
export function throughDepthClear(rect: Rect, vertices: ArrayBufferView, format: VertexInfo,
                                  indices: Uint32Array, ratio: number) {
    if (format.position !== NumericEnum.Short || indices.length !== 6 ||
        indices[0] !== 3 || indices[1] !== 0 || indices[2] !== 2 ||
        indices[3] !== 3 || indices[4] !== 2 || indices[5] !== 1) return;
    const stride = format.size, start = format.positionOffset;
    if (start + 3 * stride + 6 > vertices.byteLength) return;
    const view = new DataView(vertices.buffer, vertices.byteOffset, vertices.byteLength);
    const x = (i: number) => view.getInt16(start + i * stride, true);
    const y = (i: number) => view.getInt16(start + i * stride + 2, true);
    const z = (i: number) => view.getUint16(start + i * stride + 4, true);
    const value = z(1);
    if (x(0) !== x(3) || y(0) !== y(2) || x(1) !== x(2) || y(1) !== y(3) ||
        z(0) !== value || z(2) !== value || z(3) !== value) return;
    const left = Math.max(x(0), Math.ceil(rect.x / ratio));
    const top = Math.max(y(0), Math.ceil(rect.y / ratio));
    const right = Math.min(x(1), Math.floor((rect.x + rect.width) / ratio));
    const bottom = Math.min(y(1), Math.floor((rect.y + rect.height) / ratio));
    if (left < right && top < bottom) return {left, top, right, bottom, value};
}

export class WebGpuPspDrawDriver {
    private shaderProfiler?: ShaderProfiler;

    startShaderProfile() {
        const profiler = this.shaderProfiler ??= new ShaderProfiler(this.device);
        profiler.start();
        if (this.lazyReadback) this.lazyReadback.shaderProfiler = profiler;
    }
    stopShaderProfile() {
        if (!this.shaderProfiler) throw new Error('Start shader profiling first.');
        return this.shaderProfiler.stop();
    }
    readonly onDraw = new Signal0();
    private readonly commands: Commands;
    private readonly textures: TextureHandler;
    private frame!: Framebuffer;
    private readonly state = new GpuState();
    private readonly vs = new VertexInfo();
    private readonly projectedSprites = new ProjectedSpriteBuffer();
    private readonly spriteTexturePlanes = new SpriteTexturePlaneBuffer();
    private readonly carriedNormal = new Float32Array([0, 0, 1]);
    private readonly carriedTexcoord = new Float32Array(2);
    private readonly morphVertices = new MorphVertexBuffer();
    private readonly clipCache = new GeClipCache();
    private readonly primitiveIndexScratch = new Uint32Array(16 * 1024);
    private readonly lastTransferNormal = new Float32Array(3);
    private readonly lastTransferTexcoord = new Float32Array(2);
    private lastTransfer: BatchesTransfer | null = null;
    private visibleWidth = 480;
    private visibleHeight = 272;
    private presentation?: PresentationSettings;
    private filter?: PresentationFilter;
    private presentationPending = false;
    private disposed = false;
    private failure?: Error;
    private submissionFence?: Promise<void>;
    private unfencedSubmissions = 0;
    private unfencedUploadBytes = 0;
    private lastFenceFrame = 0;
    enableColors = true;
    enableTextures = true;
    enableSkinning = true;
    enableBilinear = true;
    textureScaling: TextureScaling = 'off';
    preciseBlending = false;
    fastBlend16Bit: boolean = defaultFastBlend16Bit;
    enableLazyReadback: boolean;
    antialiasing = false;
    drawRatio = 1;

    static async create(canvas: HTMLCanvasElement | OffscreenCanvas, stats: GpuStats, memory: Memory,
                        presentOnSubmit = typeof OffscreenCanvas !== 'undefined' && canvas instanceof OffscreenCanvas,
                        lazyReadback = typeof HTMLCanvasElement !== 'undefined' && canvas instanceof HTMLCanvasElement) {
        const adapter = await navigator.gpu?.requestAdapter();
        if (!adapter) throw new Error('WebGPU is unavailable. Check your GPU driver and use HTTPS or localhost in a browser.');
        const context = canvas.getContext('webgpu') as GPUCanvasContext | null;
        if (!context) throw new Error('Cannot initialize the WebGPU canvas.');
        const requiredFeatures = adapter.features.has(primitiveIndexFeature) ? [primitiveIndexFeature] : [];
        if (adapter.features.has('timestamp-query')) requiredFeatures.push('timestamp-query');
        const device = await adapter.requestDevice({requiredFeatures});
        try {
            const format = navigator.gpu.getPreferredCanvasFormat();
            context.configure({device, format, alphaMode: 'opaque',
                usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_DST});
            const readback = lazyReadback ? await LazyFramebufferReadback.create(device, stats, drawWidth, drawHeight) : undefined;
            const driver = new WebGpuPspDrawDriver(canvas, stats, memory, device, context, format, readback, presentOnSubmit);
            await driver.commands.validate();
            return driver;
        } catch (error) {
            device.destroy();
            throw error;
        }
    }

    private constructor(private canvas: HTMLCanvasElement | OffscreenCanvas, readonly stats: GpuStats, private memory: Memory,
                        private device: GPUDevice, private context: GPUCanvasContext, private readonly canvasFormat: GPUTextureFormat,
                        private lazyReadback?: LazyFramebufferReadback,
                        private presentOnSubmit = false) {
        this.enableLazyReadback = !!lazyReadback;
        device.addEventListener('uncapturederror', event => {
            this.failure ??= new Error(event.error.message);
        });
        device.lost.then(info => {
            if (!this.disposed) this.failure ??= new Error('WebGPU device lost: ' + info.message);
        });
        this.textures = new TextureHandler(device, stats);
        this.commands = new Commands(device, stats, this.textures.scaler);
        this.setFramebufferSize(canvas.width, canvas.height);
    }

    async reset(keepTextures = false) {
        await this.pending;
        // Decoded textures can survive a restore. The next submission checks
        // their captured pixels, palette and decode parameters before reuse.
        if (!keepTextures) this.textures.dispose();
        if (!this.lastTransfer) return;
        this.setLastTransfer(null);
        this.clipCache.clear();
        this.carriedNormal.set([0, 0, 1]);
        this.carriedTexcoord.fill(0);
        this.resize();
    }

    dispose() {
        this.disposed = true;
        this.setLastTransfer(null);
        try {
            if (this.lazyReadback) this.memory.flushVramWrites();
        } finally {
            this.lazyReadback?.dispose();
            this.textures.dispose();
            this.frame.dispose();
            this.filter?.dispose();
            this.commands.dispose();
            this.context.unconfigure();
            this.device.destroy();
        }
    }

    setFramebufferSize(width: number, height: number) {
        // A draw waiting on a fence can still present its old attachments.
        // Keep the swap chain at the same size until that draw is done.
        if (this.pending) {
            this.requestedSize = {width, height};
            return;
        }
        this.visibleWidth = width;
        this.visibleHeight = height;
        this.configurePresentation();
        this.resize();
    }

    setPresentation(settings: PresentationSettings, size?: PresentationRenderSize) {
        this.presentation = settings;
        if (size) {
            const previous = this.getFramebufferSize();
            if (previous.width !== size.width || previous.height !== size.height) {
                this.setFramebufferSize(size.width, size.height);
                this.redrawLastTransfer();
                return;
            }
        }
        if (this.pending) {
            this.presentationPending = true;
            return;
        }
        this.configurePresentation();
        this.frame.filter = this.filter;
        this.frame.refreshDisplay();
    }

    private configurePresentation() {
        this.presentationPending = false;
        const output = presentationSize(this.visibleWidth, this.visibleHeight, this.presentation);
        // The player crops the 512-wide pitch to the 480-pixel LCD.
        const pitch = Math.round(output.width * drawWidth / lcdWidth);
        if (this.canvas.width !== pitch) this.canvas.width = pitch;
        if (this.canvas.height !== output.height) this.canvas.height = output.height;
        if (output.fsr || output.fxaa || output.interpolation || output.anime4k || output.xbrz || this.canvasFormat !== 'rgba8unorm') {
            this.filter ??= new PresentationFilter(this.device);
            this.filter.configure(this.visibleWidth, this.visibleHeight, output);
        } else {
            this.filter?.dispose();
            this.filter = undefined;
        }
    }

    getFramebufferSize() { return this.requestedSize ?? {width: this.visibleWidth, height: this.visibleHeight}; }
    get supportsLazyReadback() { return !!this.lazyReadback; }
    get fastMeshBatching() { return !this.preciseBlending && this.enableTextures && this.frame.ratio > 1; }
    get fastTextureScale() { return this.preciseBlending || !this.enableTextures ? 0 : this.frame.ratio; }
    private getScaleRatio() { return this.visibleWidth / lcdWidth * (this.antialiasing ? 2 : 1); }
    private resize(capacity = this.frame?.capacity ?? drawHeight) {
        this.filter?.reset();
        this.frame?.dispose();
        this.frame = new Framebuffer(this.device, this.context, this.memory, this.stats, this.getScaleRatio(), this.antialiasing, this.lazyReadback, capacity);
        this.frame.filter = this.filter;
        mat4.ortho(this.transformMatrix2d, 0, drawWidth, capacity, 0, 0, -0xFFFF);
    }

    presentDisplay(frame: DisplayFrameBuffer) { return this.frame.presentDisplay(frame, this.shaderProfiler); }
    readFramebuffer() { return this.frame.readFramebuffer(); }
    readonly captureTexture = (texture: TextureState, endRow?: number, skipWrappedRow?: boolean, firstRow?: number) =>
        !this.disposed && this.enableLazyReadback ? this.frame.captureTexture(texture, endRow, skipWrappedRow, firstRow) : undefined;

    copyVram(transfer: VramTransfer) {
        return !this.disposed && this.enableLazyReadback && !this.preciseBlending && this.frame.copyVram(transfer);
    }

    preparePitchedDownload(transfer: VramTransfer) {
        if (!this.disposed && this.enableLazyReadback) this.frame.preparePitchedDownload(transfer);
    }

    copyPitchedDownload(transfer: VramTransfer) {
        return !this.disposed && this.enableLazyReadback && this.frame.copyPitchedDownload(transfer);
    }

    applyDepthMask(scene: number, depth: number, scratch: number, clut: TextureState['clut']) {
        return !this.disposed && this.enableLazyReadback && !this.preciseBlending &&
            this.frame.applyDepthMask(scene, depth, scratch, clut);
    }

    private setLastTransfer(transfer: BatchesTransfer | null) {
        if (this.lastTransfer === transfer) return;
        if (this.lastTransfer) OptimizedDrawBufferTransfer.release(this.lastTransfer);
        this.lastTransfer = transfer;
    }

    captureFrame(): DisplayFrameState {
        return {
            transfer: this.lastTransfer && OptimizedDrawBufferTransfer.serialize(this.lastTransfer),
            normal: this.carriedNormal.slice(),
            texcoord: this.carriedTexcoord.slice(),
            transferNormal: this.lastTransferNormal.slice(),
            transferTexcoord: this.lastTransferTexcoord.slice(),
        };
    }

    restoreFrame(frame: DisplayFrameState) {
        this.setLastTransfer(frame.transfer);
        this.lastTransferNormal.set(frame.transferNormal);
        this.lastTransferTexcoord.set(frame.transferTexcoord);
        this.carriedNormal.set(frame.normal);
        this.carriedTexcoord.set(frame.texcoord);
        if (!frame.scanout || !this.frame.restoreDisplay(frame.scanout)) this.redrawLastTransfer();
    }

    redrawLastTransfer(): void {
        if (!this.lastTransfer) return;
        if (this.pending) { this.redrawRequested = true; return; }
        this.frame.invalidateColor();
        const currentNormal = this.carriedNormal.slice();
        const currentTexcoord = this.carriedTexcoord.slice();
        this.carriedNormal.set(this.lastTransferNormal);
        this.carriedTexcoord.set(this.lastTransferTexcoord);
        try {
            this.render(this.lastTransfer, false).catch(error => console.error('GE redraw failed', error));
        } finally {
            this.carriedNormal.set(currentNormal);
            this.carriedTexcoord.set(currentTexcoord);
        }
    }


    projectionMatrix = mat4.create();
    viewMatrix = mat4.create();
    worldMatrix = mat4.create();
    private worldViewMatrix = mat4.create();
    transformMatrix = mat4.create();
    transformMatrix2d = mat4.create();
    private projectedPosition?: ReturnType<typeof gePositionTransform>;
    private readonly projectedPositionResult = new Float32Array(4);

    private setMatrices(projectionMatrix: Float32Array, viewMatrix: Float32Array, worldMatrix: Float32Array) {
        // Most consecutive draws share the matrices. Compare the packed view
        // and world inputs in one pass through their common index mapping.
        const previousProjection = this.projectionMatrix, previousView = this.viewMatrix, previousWorld = this.worldMatrix;
        let unchanged = true;
        for (let i = 0; i < 16; i++) {
            if (projectionMatrix[i] === previousProjection[i]) continue;
            unchanged = false;
            break;
        }
        if (unchanged) {
            for (let i = 0; i < 12; i++) {
                const index = MAT4_3_IDX[i];
                if (viewMatrix[i] === previousView[index] && worldMatrix[i] === previousWorld[index]) continue;
                unchanged = false;
                break;
            }
            if (unchanged) return;
        }
        mat4.from4x4(this.projectionMatrix, projectionMatrix);
        mat4.from4x3(this.viewMatrix, viewMatrix);
        mat4.from4x3(this.worldMatrix, worldMatrix);

        multiplyGeMatrices(this.worldViewMatrix, this.viewMatrix, this.worldMatrix);
        multiplyGeMatrices(this.transformMatrix, this.projectionMatrix, this.worldViewMatrix);
        this.projectedPosition = undefined;
    }


    private unconditionalStencilStep(): number {
        const {stencil, depthTest, clearing} = this.state;
        if (clearing || !stencil.enabled || stencil.func !== TestFunctionEnum.Always) return 0;
        if (depthTest.enabled && stencil.zfail !== stencil.zpass) return 0;
        if (stencil.zpass === StencilOperationEnum.Increment) return 1;
        if (stencil.zpass === StencilOperationEnum.Decrement) return -1;
        return 0;
    }


    private clearStencilAlpha(input: Uint8Array, vertex: VertexInfo, stride: number, bits: number) {
        if (!vertex.hasColor) return expandStencilBits(Math.round(this.state.ambientModelColor.a * 255), bits);
        const data = new DataView(input.buffer, input.byteOffset, input.byteLength);
        const format = vertex.color - ColorEnum.Color5650;
        let stencil: number | undefined;
        for (let offset = vertex.colorOffset; offset + vertex.colorSize <= input.length; offset += stride) {
            const rgba = vertex.color === ColorEnum.Color8888 ? data.getUint32(offset, true) :
                PixelConverter.unpackToRGBA(format, data.getUint16(offset, true));
            const value = expandStencilBits(rgba >>> 24, bits);
            if (stencil !== undefined && stencil !== value) return undefined;
            stencil = value;
        }
        return stencil;
    }

    private trianglePosition(view: DataView, vertex: VertexInfo, index: number, requireVisibleHalfSpace = false,
                             output = {x: 0, y: 0, reciprocalW: 0}) {
        const base = index * vertex.size;
        if (base + vertex.size > view.byteLength) return;
        const matrix = this.transformMatrix;
        const {viewport, offset} = this.state;
        const position = base + vertex.positionOffset;
        const positionType = vertex.position;
        const scale = vertex.transform2D ? 1 : positionType === NumericEnum.Byte ? 128 : positionType === NumericEnum.Short ? 32768 : 1;
        const x = readVertexComponent(view, position, positionType) / scale;
        const y = readVertexComponent(view, position + vertex.positionSize, positionType) / scale;
        if (vertex.transform2D) {
            output.x = Math.trunc(x * 16) / 16;
            output.y = Math.trunc(y * 16) / 16;
            output.reciprocalW = 1;
            return output;
        }
        const sourceZ = readVertexComponent(view, position + vertex.positionSize * 2, positionType) / scale;
        if (requireVisibleHalfSpace) {
            // WebGPU also computes the homogeneous W before the GE's
            // fixed-point transform. Exclude ill-conditioned projections
            // where the viewport rounding margin cannot bound both paths.
            const wx = matrix[3] * x, wy = matrix[7] * y, wz = matrix[11] * sourceZ, wt = matrix[15];
            const w = wx + wy + wz + wt;
            if (!(w > 0) || Math.abs(wx) + Math.abs(wy) + Math.abs(wz) + Math.abs(wt) > 8 * w) return;
            const magnitude = (row: number) => Math.abs(matrix[row] * x) + Math.abs(matrix[row + 4] * y) +
                Math.abs(matrix[row + 8] * sourceZ) + Math.abs(matrix[row + 12]);
            if (!(Math.max(magnitude(0) * Math.abs(viewport.width), magnitude(1) * Math.abs(viewport.height)) <= 1024 * w)) return;
        }
        const z = truncateFloat24(sourceZ);
        const tx = truncateFloat24(x), ty = truncateFloat24(y);
        const result = this.projectedPositionResult;
        (this.projectedPosition ??= gePositionTransform(matrix))(result, tx, ty, z);
        const w = result[3];
        if (!(w > 0) || !Number.isFinite(w)) return;
        const reciprocalW = geReciprocal(w);
        const ndcX = truncateFloat24(result[0] * reciprocalW);
        const ndcY = truncateFloat24(result[1] * reciprocalW);
        const screenX = addFloat24ViewportCenter(truncateFloat24(ndcX * viewport.width), viewport.x);
        const screenY = addFloat24ViewportCenter(truncateFloat24(ndcY * viewport.height), viewport.y);
        output.x = Math.floor(screenX * 16) / 16 - offset.x;
        output.y = Math.floor(screenY * 16) / 16 - offset.y;
        output.reciprocalW = reciprocalW;
        return output;
    }

    private projectedFeedbackBounds(input: Uint8Array, format: VertexInfo, elements: Uint32Array, ratio: number) {
        const view = new DataView(input.buffer, input.byteOffset, input.byteLength);
        const points: ({x: number; y: number} | null | undefined)[] = new Array(Math.floor(input.byteLength / format.size));
        const bounds = (first: number, count: number) => {
            let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity;
            for (let i = first; i < first + count; i++) {
                const index = elements[i];
                if (points[index] === undefined) points[index] = this.trianglePosition(view, format, index, true) ?? null;
                const point = points[index];
                if (!point || !(Math.abs(point.x) <= 1024 && Math.abs(point.y) <= 1024)) return;
                left = Math.min(left, point.x);
                right = Math.max(right, point.x);
                top = Math.min(top, point.y);
                bottom = Math.max(bottom, point.y);
            }
            // Keep a margin for the host's viewport arithmetic and edge bias.
            return {left: Math.floor((left - 2) * ratio), right: Math.ceil((right + 2) * ratio),
                top: Math.floor((top - 2) * ratio), bottom: Math.ceil((bottom + 2) * ratio)};
        };
        const shareEdge = (first: number, other: number) => {
            let a = -1, b = -1, c = -1;
            for (let i = first; i < first + 3; i++) {
                const index = elements[i];
                if (index !== elements[other] && index !== elements[other + 1] && index !== elements[other + 2]) {
                    if (c !== -1) return false;
                    c = index;
                } else if (a === -1) a = index;
                else b = index;
            }
            if (a === -1 || b === -1 || c === -1) return false;
            const start = points[a]!, end = points[b]!, opposite = points[c]!;
            const dx = end.x - start.x, dy = end.y - start.y;
            const side = (p: {x: number; y: number}) => {
                const x = p.x - start.x, y = p.y - start.y;
                const cross = dx * y - dy * x;
                // Each projected coordinate can move by two pixels. Bound
                // the error in the cross product of two coordinate differences.
                const error = 4 * (Math.abs(dx) + Math.abs(dy) + Math.abs(x) + Math.abs(y)) + 32;
                return Math.abs(cross) > error ? Math.sign(cross) : 0;
            };
            const left = side(opposite);
            if (!left) return false;
            for (let i = other; i < other + 3; i++) {
                const index = elements[i];
                if (index === a || index === b) continue;
                const right = side(points[index]!);
                // Identical vertex inputs place the common edge at the same
                // host coordinates. Both sides use the top-left coverage rule.
                return left === -right;
            }
            return false;
        };
        return {bounds, shareEdge};
    }

    private triangleColorPlane(input: Uint8Array, vertex: VertexInfo, indices: Uint32Array) {
        const view = new DataView(input.buffer, input.byteOffset, input.byteLength);
        const points: {x: number; y: number; color: number}[] = [];
        for (const index of indices) {
            const point = this.trianglePosition(view, vertex, index);
            if (!point) return;
            const colorOffset = index * vertex.size + vertex.colorOffset;
            const color = vertex.color === ColorEnum.Color8888 ? view.getUint32(colorOffset, true) :
                PixelConverter.unpackToRGBA(vertex.color - ColorEnum.Color5650, view.getUint16(colorOffset, true));
            points.push({...point, color});
        }
        if (points.every(point => point.color === points[0].color)) return;
        return geColorPlane(points);
    }

    private rasterPixels = new Uint8Array(0);
    private rasterPixelIndices?: Uint32Array;
    private readonly clippedVertexFormat = new VertexInfo();

    private pointIndices(count: number) {
        const size = Math.min(count, rasterPixelLimit);
        const previous = this.rasterPixelIndices;
        if (previous && previous.length >= size) return previous.subarray(0, size);
        const capacity = Math.min(rasterPixelLimit, Math.max(size, (previous?.length ?? 0) * 2));
        const indices = new Uint32Array(capacity);
        for (let index = 0; index < capacity; index++) indices[index] = index;
        this.rasterPixelIndices = indices;
        return indices.subarray(0, size);
    }

    private pixelBuffer(format: VertexInfo) {
        const size = rasterPixelLimit * format.size;
        if (this.rasterPixels.length < size) this.rasterPixels = new Uint8Array(size);
        return this.rasterPixels;
    }

    private rasterizeLineBatch(input: Uint8Array, format: VertexInfo, indices: Uint32Array, type: PrimitiveType): RasterizedPrimitiveBatch | undefined {
        const step = type === PrimitiveType.LineStrip ? 1 : 2;
        const lines = new Uint32Array(Math.max(0, Math.floor((indices.length + step - 2) / step)) * 2);
        for (let index = 0, dest = 0; index + 1 < indices.length; index += step) {
            const a = indices[index], b = indices[index + 1];
            if ((Math.max(a, b) + 1) * format.size > input.length) return;
            lines[dest++] = a;
            lines[dest++] = b;
        }
        const smooth = this.state.shadeModel !== ShadingModelEnum.Flat;
        const antialias = (this.state.data[Op.ANTIALIASENABLE] & 1) !== 0;
        const lineEnds: number[] = [];
        const pixels = rasterizeThroughLines(input, lines, format, smooth, this.pixelBuffer(format), antialias, lineEnds);
        if (pixels) return {pixels, indices: this.pointIndices(pixels.length / format.size), primitive: PrimitiveType.Points, lineEnds};
    }

    private rasterizeTriangleBatch(input: Uint8Array, format: VertexInfo, indices: Uint32Array, type: PrimitiveType,
                                   depth: boolean, force = false, fog?: TriangleFog): RasterizedPrimitiveBatch | undefined {
        const smooth = this.state.shadeModel !== ShadingModelEnum.Flat;
        const view = new DataView(input.buffer, input.byteOffset, input.byteLength);
        const count = type === PrimitiveType.Triangles ? Math.floor(indices.length / 3) : Math.max(0, indices.length - 2);
        if (!count && !force) return;
        const triangles = new Uint32Array(count * 3);
        let varied = force || fog !== undefined;
        for (let triangle = 0; triangle < count; triangle++) {
            const start = triangle * 3;
            writeTriangleIndices(triangles, start, indices, type, 0, triangle);
            const a = triangles[start] * format.size, b = triangles[start + 1] * format.size, c = triangles[start + 2] * format.size;
            if (Math.max(a, b, c) + format.size > input.length) return;
            if (varied) continue;
            const varies = (offset: number) => {
                const first = view.getUint32(a + offset, true);
                return first !== view.getUint32(b + offset, true) || first !== view.getUint32(c + offset, true);
            };
            varied = (depth && varies(format.positionOffset + 8)) || (smooth && varies(format.colorOffset));
        }
        if (!varied) return;
        if (!depth && !this.preciseBlending && this.frame.ratio > 1) {
            const rectangle = rasterizeFlatRectangle(view, triangles, format, fog);
            if (rectangle) return {pixels: rectangle, indices: this.pointIndices(6), primitive: PrimitiveType.Triangles,
                includesFog: fog !== undefined};
        }
        const pixels = rasterizeThroughTriangles(input, triangles, format, smooth, this.pixelBuffer(format), fog);
        if (!pixels) return;
        return {pixels, indices: this.pointIndices(pixels.length / format.size), primitive: PrimitiveType.Points, includesFog: fog !== undefined};
    }

    // A closing HUD panel can shrink between native pixel centers. At higher
    // scales it would reappear as a hairline. Keep both triangles if either
    // one still covers a GE sample, including on an edge.
    private emptyHudStrip(input: Uint8Array, vertex: VertexInfo, indices: Uint32Array) {
        const view = new DataView(input.buffer, input.byteOffset, input.byteLength);
        const points = [];
        let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
        for (const index of indices) {
            const point = this.trianglePosition(view, vertex, index);
            if (!point) return false;
            left = Math.min(left, point.x);
            right = Math.max(right, point.x);
            top = Math.min(top, point.y);
            bottom = Math.max(bottom, point.y);
            if (right - left > 1 && bottom - top > 1) return false;
            points.push(point);
        }
        if (!(left >= 0 && top >= 0 && right <= drawWidth && bottom <= this.frame.capacity)) return false;
        for (let i = 0; i < 2; i++) {
            const edges = geTriangleSetup(points.slice(i, i + 3))?.coverage();
            if (!edges) continue;
            for (let y = Math.ceil(top - 0.5) + 0.5; y <= bottom; y++) {
                for (let x = Math.ceil(left - 0.5) + 0.5; x <= right; x++) {
                    if (edges.every(edge => edge.base + edge.x * x * 16 + edge.y * y * 16 >= 0)) return false;
                }
            }
        }
        return true;
    }

    private readonly texturePlaneIndices = new Uint32Array(3);
    private readonly texturePlaneNormal = new Float32Array(3);
    private readonly texturePlaneVertices = new Map<number, TexturePlanePoint>();
    private readonly texturePlanePoints: TexturePlanePoint[] = [];
    private readonly texturePlaneSource = {x: 0, y: 0, reciprocalW: 0};
    private readonly texturePlaneSamples = Array.from({length: maxTexturePlaneTriangles * 3},
        (): TexturePlanePoint => ({x: 0, y: 0, s: 0, t: 0, q: 0}));
    private readonly textureTriangleSetup = new GeTriangleSetup();
    private readonly texturePlaneBuffer = new Int32Array(maxTexturePlaneTriangles * texturePlaneWords);
    private readonly texturePlaneScales = new Float32Array(this.texturePlaneBuffer.buffer);

    private triangleTexturePlanes(input: Uint8Array, vertex: VertexInfo, indices: Uint32Array, primitive: PrimitiveType,
                                  projection: boolean) {
        const connected = primitive === PrimitiveType.TriangleFan || primitive === PrimitiveType.TriangleStrip;
        const count = connected ? indices.length - 2 : Math.floor(indices.length / 3);
        // Keep larger meshes batched in WebGPU rather than submitting a draw per triangle.
        if (count < 1 || count > (projection ? 2 : maxTexturePlaneTriangles)) return;
        const view = new DataView(input.buffer, input.byteOffset, input.byteLength);
        const {texture, viewport, offset} = this.state;
        const matrix = this.texMat;
        if (projection) mat4.from4x3(matrix, texture.matrix);
        const mip = texture.mipmap;
        const rowWidth = Math.min(mip.textureWidth, mip.rowStride);
        if (!rowWidth) return;
        const ratio = mip.textureWidth / rowWidth;
        const divisor = vertex.texture === NumericEnum.Byte ? 128 : vertex.texture === NumericEnum.Short && !vertex.transform2D ? 32768 : 1;
        const normal = this.texturePlaneNormal;
        const triangleIndices = this.texturePlaneIndices;
        const {scaleU, scaleV, offsetU, offsetV} = texture;
        const exactCoverage = this.frame.ratio <= 1 || this.preciseBlending;
        const canvasScale = exactCoverage && !projection ? this.getScaleRatio() : 0;
        // A triangle list with more references than vertices also shares
        // projections and texture coordinates under the same GE state.
        const sharedVertices = count > 1 && (connected || count * 3 > Math.floor(input.length / vertex.size))
            ? this.texturePlaneVertices : undefined;
        sharedVertices?.clear();
        const setup = this.textureTriangleSetup;
        const points = this.texturePlanePoints;
        let usedSamples = 0;
        const planes = [];
        for (let triangle = 0; triangle < count; triangle++) {
            writeTriangleIndices(triangleIndices, 0, indices, primitive, 0, triangle);
            // The expanded draw also omits repeated-index strip connectors.
            if (connected && (triangleIndices[0] === triangleIndices[1] ||
                triangleIndices[1] === triangleIndices[2] || triangleIndices[0] === triangleIndices[2])) continue;
            for (let corner = 0; corner < 3; corner++) {
                const index = triangleIndices[corner];
                const shared = sharedVertices?.get(index);
                if (shared) {
                    points[corner] = shared;
                    continue;
                }
                const point = this.trianglePosition(view, vertex, index, false, this.texturePlaneSource);
                if (!point) return;
                const base = index * vertex.size;
                let s: number, t: number, q = 1;
                if (projection) {
                    readVertexNormal(normal, view, base, vertex);
                    const [x, y, z] = normal;
                    const scale = (vertex.reversedNormal ? -1 : 1) / (Math.hypot(x, y, z) || 1);
                    s = geMatrixDot(matrix, 0, x * scale, y * scale, z * scale, 1);
                    t = geMatrixDot(matrix, 1, x * scale, y * scale, z * scale, 1);
                    q = geMatrixDot(matrix, 2, x * scale, y * scale, z * scale, 1);
                } else {
                    const u = readVertexComponent(view, base + vertex.textureOffset, vertex.texture, true) / divisor;
                    const v = readVertexComponent(view, base + vertex.textureOffset + vertex.textureSize, vertex.texture, true) / divisor;
                    s = vertex.transform2D ? u : addFloat24ViewportCenter(truncateFloat24(u * scaleU), offsetU) * ratio;
                    t = vertex.transform2D ? v : addFloat24ViewportCenter(truncateFloat24(v * scaleV), offsetV);
                }
                const w = point.reciprocalW;
                // Each batch keeps one sample per referenced vertex until its planes are built.
                const sample = this.texturePlaneSamples[usedSamples++];
                sample.x = point.x;
                sample.y = point.y;
                sample.s = truncateFloat24(truncateFloat24(s) * w);
                sample.t = truncateFloat24(truncateFloat24(t) * w);
                sample.q = truncateFloat24(truncateFloat24(q) * w);
                sharedVertices?.set(index, sample);
                points[corner] = sample;
            }
            if (!setup.set(points)) return;
            const [a, b, c] = points;
            const sPlane = setup.texturePlane(a.s, b.s, c.s, true);
            const tPlane = setup.texturePlane(a.t, b.t, c.t, true);
            const qPlane = setup.texturePlane(a.q, b.q, c.q, true);
            if (!sPlane || !tPlane || !qPlane) return;
            // Through-mode vertices carry texel coordinates. Normalize after setting up the planes.
            if (vertex.transform2D) {
                sPlane.scale /= rowWidth;
                tPlane.scale /= mip.textureHeight;
            }
            const components = [sPlane, tPlane, qPlane];
            if (projection) {
                planes.push({components});
                continue;
            }
            const coverage = setup.coverage();
            if (coverage.some(edge => Math.abs(edge.base) + 512 * 16 * Math.abs(edge.x) + this.frame.capacity * 16 * Math.abs(edge.y) >= 0x80000000)) return;
            // Native coverage tests GE subpixels after expanding the triangle.
            // At higher scales use WebGPU sample positions for all adjacent
            // triangles, retaining the GE planes for texture coordinates and LOD.
            let expansion: {ids: Uint32Array; x: number[]; y: number[]; centerX: number; centerY: number; amount: number} | undefined;
            if (exactCoverage) {
                const x = vertex.transform2D ? points.map(point => point.x * 2 / drawWidth - 1) :
                    points.map(point => (point.x + offset.x - viewport.x) / Math.abs(viewport.width));
                const y = vertex.transform2D ? points.map(point => 1 - point.y * 2 / this.frame.capacity) :
                    points.map(point => (viewport.y - point.y - offset.y) / Math.abs(viewport.height));
                const twiceArea = Math.abs((b.x - a.x) * (c.y - a.y) - (c.x - a.x) * (b.y - a.y));
                const longestEdge = Math.max(Math.hypot(b.x - a.x, b.y - a.y), Math.hypot(c.x - a.x, c.y - a.y),
                    Math.hypot(c.x - b.x, c.y - b.y));
                expansion = {ids: triangleIndices.slice(), x, y, amount: Math.min(1, 3 / 16 * longestEdge / twiceArea),
                    centerX: (a.x + b.x + c.x) / 3 * canvasScale, centerY: (a.y + b.y + c.y) / 3 * canvasScale};
            }
            planes.push({components, raster: {coverage, rightEdge: setup.rightEdge, expansion}});
        }
        return planes.length ? planes : undefined;
    }

    private pending?: Promise<void>;
    private redrawRequested = false;
    private requestedSize?: {width: number; height: number};

    async drawBatchesTransfer(transfer: BatchesTransfer, next?: GpuState) {
        try {
            while (this.pending) await this.pending;
            if (this.disposed) return;
            if (this.failure) throw this.failure;
            this.setLastTransfer(transfer);
        } finally {
            if (this.lastTransfer !== transfer) OptimizedDrawBufferTransfer.release(transfer);
        }
        this.lastTransferNormal.set(this.carriedNormal);
        this.lastTransferTexcoord.set(this.carriedTexcoord);
        try {
            await (this.pending = this.render(transfer, true, next));
            if (this.failure) throw this.failure;
        } finally {
            this.pending = undefined;
            if (this.requestedSize && !this.disposed) {
                const {width, height} = this.requestedSize;
                this.requestedSize = undefined;
                this.setFramebufferSize(width, height);
            }
            if (this.presentationPending && !this.disposed) this.setPresentation(this.presentation!);
            if (this.redrawRequested && !this.disposed) {
                this.redrawRequested = false;
                this.redrawLastTransfer();
            }
        }
    }

    private async render(transfer: BatchesTransfer, sync: boolean, next?: GpuState) {
        const profiler = this.shaderProfiler;
        const encoding = 'GE geometry encoding and submission';
        let encodeStart = profiler?.beginHostOperation();
        if (this.frame.ratio !== this.getScaleRatio()) this.resize();
        this.frame.allowLazyReadback = this.enableLazyReadback;
        this.frame.allowEarlyColorRestore = sync && !this.preciseBlending;
        this.frame.allowDeferredStencil = sync && !this.preciseBlending;
        const {buffer, data} = transfer;
        const batches = sync && !this.preciseBlending && this.drawRatio === 1 && !this.presentOnSubmit
            ? groupScreenTiles(transfer, this.state) : transfer.batches;
        const geometry = OptimizedDrawBufferTransfer.geometry(transfer);
        const vertices = geometry?.vertices ?? new Uint8Array(buffer, data.data, data.datasize);
        const indices = geometry?.indices ?? new Uint32Array(buffer, data.indices, data.indicesCount);
        const state = this.state;
        this.stats.webgpuUploadBytes = 0;
        this.textures.startFrame();
        if (!sync) this.frame.ensureColorRows(0, this.frame.height);
        this.commands.begin(this.frame, sync);
        const count = Math.floor(batches.length * this.drawRatio);
        this.clipCache.begin(count, geometry !== undefined, geometry?.vertices);
        let submittedUploadBytes = 0;
        for (let i = 0; i < count; i++) {
            const batch = batches[i];
            state.writeData(batchState(buffer, batch));
            const pageX = displayPageX(state, batch, vertices, this.vs);
            if (sync) {
                const writesDepth = state.clearing ? !!(state.clearFlags & Clear.Depth) :
                    state.depthTest.enabled && !state.depthTest.mask;
                const rows = renderHeight(state.data);
                const grow = rows > this.frame.capacity;
                const submit = i && (grow || this.frame.changesTarget(state, writesDepth, pageX));
                if (submit) {
                    this.commands.submit(false, true);
                    const pending = this.finishSubmission(this.stats.webgpuUploadBytes - submittedUploadBytes);
                    if (pending) {
                        profiler?.endHostOperation(encoding, encodeStart);
                        await pending;
                        encodeStart = profiler?.beginHostOperation();
                    }
                    submittedUploadBytes = this.stats.webgpuUploadBytes;
                    if (this.disposed) return;
                }
                if (grow) {
                    // Grow only after submitting the old attachments. Later LCD
                    // draws still use their own 272-row VRAM range and scissor.
                    this.resize(rows);
                    this.frame.allowLazyReadback = this.enableLazyReadback;
                    this.frame.allowEarlyColorRestore = !this.preciseBlending;
                    this.frame.allowDeferredStencil = !this.preciseBlending;
                }
                if (submit || grow) this.commands.begin(this.frame);
                this.commands.selectTarget(state, writesDepth, pageX);
            }
            i += this.drawOptimized(buffer, batches, vertices, indices, i, pageX) ?? 0;
        }
        this.commands.submit(!sync || this.presentOnSubmit, sync && count > 0);
        this.textures.endFrame();
        profiler?.endHostOperation(encoding, encodeStart);
        if (sync && count > 0) {
            const pending = this.finishSubmission(this.stats.webgpuUploadBytes - submittedUploadBytes);
            if (pending) await pending;
            if (next && !this.disposed && this.fastTextureScale && this.enableBilinear && this.enableColors &&
                isProjectedStripReduction(next)) await this.frame.prepareStripReadback(next);
        }
        this.onDraw.dispatch();
    }

    private finishSubmission(uploadBytes: number) {
        const readback = this.frame.readback();
        if (readback !== true) {
            const mapped = this.shaderProfiler?.measureWait('framebuffer map wait', readback) ?? readback;
            return mapped.then(() => {
                // The mapped readback already waited for the queue.
                this.submissionFence = undefined;
                this.unfencedSubmissions = this.unfencedUploadBytes = 0;
            });
        }
        this.unfencedSubmissions++;
        this.unfencedUploadBytes += uploadBytes;
        // A single display image can use dozens of small offscreen passes.
        // Keep them queued in order, bounding the group even without a flip.
        const resident = this.enableLazyReadback && !this.presentOnSubmit && !this.preciseBlending;
        if (this.unfencedUploadBytes < 8 * 1024 * 1024 &&
            (resident ? this.unfencedSubmissions < 32 && this.lastFenceFrame === this.stats.presentedFrames :
                this.unfencedSubmissions < 8)) return;
        if (resident) this.lastFenceFrame = this.stats.presentedFrames;

        // Several small GE lists can share one fence. When a group is queued,
        // wait for the preceding group to bound the work still on the GPU.
        const previous = this.submissionFence;
        this.submissionFence = this.device.queue.onSubmittedWorkDone().catch(error => {
            this.failure ??= new Error(String(error));
        });
        this.unfencedSubmissions = this.unfencedUploadBytes = 0;
        if (previous) return this.shaderProfiler?.measureWait('GE queue wait', previous) ?? previous;
    }

    private drawOptimized(data: ArrayBuffer, batches: OptimizedBatchTransfer[], verticesData: Uint8Array, indices: Uint32Array<ArrayBuffer>, slot: number, pageX?: number) {
        const batch = batches[slot];
        const state = this.state;
        const logicOp = state.logicOp.enabled ? state.data[Op.LOP] & 15 : 3;
        // GE_LOGIC_NOOP preserves RGB even when blending is enabled. Depth
        // and stencil can still change, and clear mode ignores logic ops.
        const keepColor = !state.clearing && logicOp === 5;
        if (keepColor && !state.stencil.enabled && (!state.depthTest.enabled || state.depthTest.mask)) return;
        this.setMatrices(state.projectionMatrix, state.viewMatrix, state.worldMatrix);
        let vs = this.vs.setState(state);
        const primType = batch.primType;
        const isSprite = primType === PrimitiveType.Sprites;
        const throughSprite = isSprite && vs.transform2D;
        const projectedSprite = isSprite && !vs.transform2D;
        const lighting = !vs.transform2D && state.lightning.enabled;
        const depth = state.clearing ? (state.clearFlags & Clear.Depth) !== 0 : state.depthTest.enabled;
        const fog = state.fog.enabled && !state.clearing && (batch.immediate || !vs.transform2D);
        const spriteSource = depth || fog;
        const textured = state.isTextured && this.enableTextures;
        const colorMask = state.data[Op.PMSKC] & 0xffffff;
        const blend = state.blending;
        const framebufferStencilBits = PixelConverter.framebufferStencilBits(state.drawPixelFormat);
        const linePrimitive = primType === PrimitiveType.Lines || primType === PrimitiveType.LineStrip;
        const alphaBlend = blend.equation === GuBlendingEquation.Add && blend.functionSource === GuBlendingFactor.GU_SRC_ALPHA &&
            blend.functionDestination === GuBlendingFactor.GU_ONE_MINUS_SRC_ALPHA;
        const alphaTriangles = primType >= PrimitiveType.Triangles && primType <= PrimitiveType.TriangleFan &&
            batch.indexCount <= 48 && alphaBlend;
        const alphaLines = linePrimitive && !textured && !fog && !lighting && vs.position === NumericEnum.Float &&
            vs.color === ColorEnum.Color8888 && alphaBlend;
        const format = state.drawPixelFormat;
        const fastBlend16Bit = this.fastBlend16Bit && format <= PixelFormat.RGBA_4444;
        const preciseBlend = this.preciseBlending || (format !== PixelFormat.RGBA_8888 && !fastBlend16Bit);
        const fixedOverwrite = format === PixelFormat.RGBA_5650 &&
            blend.equation === GuBlendingEquation.Add && blend.functionSource === GuBlendingFactor.GU_FIX &&
            blend.functionDestination === GuBlendingFactor.GU_FIX && (state.data[Op.SFIX] & 0xffffff) === 0xffffff &&
            (state.data[Op.DFIX] & 0xffffff) === 0;
        // Without vertex alpha, opaque material and ambient lighting produce
        // alpha 255. The texture must also leave that alpha alone.
        const opaqueSourceOver = format === PixelFormat.RGBA_4444 && alphaBlend && !batch.immediate && !vs.hasColor &&
            (state.data[Op.MATERIALALPHA] & 255) === 255 &&
            (!lighting || (state.data[Op.AMBIENTALPHA] & 255) === 255) &&
            (!textured || !state.texture.hasAlpha || (this.enableColors && state.texture.effect === TextureEffect.Decal));
        // Unit source and zero destination are exactly the source. The shader
        // still performs the GE tests, dithering and native color quantization.
        const overwrite = !preciseBlend && !colorMask && logicOp === 3 && (fixedOverwrite || opaqueSourceOver);
        const blending = blend.enabled && !overwrite;
        const nativeBlend = !blending || (preciseBlend && (isSprite || alphaTriangles || alphaLines)) ? undefined :
            nativeColorBlend(state, preciseBlend, fastBlend16Bit);
        // Depth and stencil tests still run when every RGB channel is protected.
        const writesColor = !state.clearing && !keepColor && colorMask !== 0xffffff;
        const blendFramebuffer = writesColor && blending && !nativeBlend;
        const usesDestAlpha = (factor: GuBlendingFactor) => factor === GuBlendingFactor.GU_DST_ALPHA ||
            factor === GuBlendingFactor.GU_ONE_MINUS_DST_ALPHA || factor === GuBlendingFactor.GU_DOUBLE_DST_ALPHA ||
            factor === GuBlendingFactor.GU_ONE_MINUS_DOUBLE_DST_ALPHA;
        const blendReadsStencil = blendFramebuffer && framebufferStencilBits > 0 && blend.equation <= GuBlendingEquation.ReverseSubstract &&
            (usesDestAlpha(blend.functionSource) || usesDestAlpha(blend.functionDestination));
        const stencilOnlyBlend = !!nativeBlend?.stencilBlend;
        const feedback = stencilOnlyBlend || blendFramebuffer ||
            (writesColor && !blending && (logicOp !== 3 || rgbWriteMask(colorMask) === undefined));
        const colorFeedback = feedback && !stencilOnlyBlend;

        const textureProjection = textured && !vs.transform2D && state.texture.textureMapMode === TextureMapMode.GU_TEXTURE_MATRIX;
        const morph = vs.realMorphingVertexCount > 1;
        let input: Uint8Array = verticesData.subarray(batch.dataLow, batch.dataHigh);
        if (morph) {
            const packed = textured && !batch.immediate && primType >= PrimitiveType.Triangles && primType <= PrimitiveType.TriangleFan &&
                this.morphVertices.selectPackedTarget(input, vs, state);
            if (!packed) input = this.morphVertices.blend(input, vs, state);
            vs = this.morphVertices.format;
        }
        const bones = this.enableSkinning ? state.skinning.boneMatrices : undefined;
        const drawIndices = indices.subarray(batch.indexLow, batch.indexHigh);
        const rasterizable = vs.position === NumericEnum.Float && vs.color === ColorEnum.Color8888 &&
            !batch.immediate && !vs.hasWeight && !textured && !state.clearing && !state.stencil.enabled && !lighting;
        const rasterizableFog = fog && this.enableColors && Number.isFinite(state.fog.far) && Number.isFinite(state.fog.dist);
        const rasterizableTriangles = rasterizable && (!fog || rasterizableFog) && !feedback &&
            primType >= PrimitiveType.Triangles && primType <= PrimitiveType.TriangleFan;
        const largeViewport = Math.abs(state.viewport.width) > drawWidth / 2 || Math.abs(state.viewport.height) > 272 / 2;
        // Filtered, mipmapped meshes can use WebGPU derivatives even on short
        // strips. Keep through-mode blits and precise draws on GE texture planes.
        const mesh = !morph && !vs.transform2D && !vs.hasWeight && !batch.immediate;
        const pullStrip = mesh && !this.preciseBlending && primType === PrimitiveType.TriangleStrip &&
            state.clipPlane.enabled && !rasterizableTriangles && !feedback && framebufferStencilBits !== 4 &&
            (drawIndices.length > maxTexturePlaneTriangles + 2 ||
                (drawIndices.length >= 3 && this.fastMeshBatching && this.enableBilinear && isFilteredMipStrip(state, vs)));
        const merged = pullStrip && this.drawRatio === 1 && textured && vs.hasPosition && vs.hasTexture && !vs.hasIndex &&
            state.texture.textureMapMode === TextureMapMode.GU_TEXTURE_COORDS &&
            state.texture.mipmap.textureWidth <= state.texture.mipmap.rowStride
            ? joinUvStrips(data, indices, batches, slot, vs.size) : undefined;
        if (merged) input = verticesData.subarray(batch.dataLow, merged.last.dataHigh);
        if (!batch.immediate && (vs.hasNormal || vs.hasTexture) && input.length >= vs.size) {
            const tail = merged?.last ?? batch;
            const last = isSprite ? input.length / vs.size - (projectedSprite || morph ? 1 : 3) : indices[tail.indexHigh - 1];
            const offset = tail.dataLow - batch.dataLow + last * vs.size;
            if (offset >= 0 && offset < input.length) {
                const vertices = new DataView(input.buffer, input.byteOffset, input.byteLength);
                if (vs.hasNormal) readVertexNormal(this.carriedNormal, vertices, offset, vs, bones);
                if (vs.hasTexture) {
                    const start = offset + vs.textureOffset;
                    const scale = vs.texture === NumericEnum.Byte ? 128 : vs.texture === NumericEnum.Short && !vs.transform2D ? 32768 : 1;
                    for (let axis = 0; axis < 2; axis++) {
                        this.carriedTexcoord[axis] = readVertexComponent(vertices, start + axis * vs.textureSize, vs.texture, true) / scale;
                    }
                }
            }
        }
        if (!vs.hasPosition) return;
        // Update the GE's carried attributes even when the bounds resolve clipping.
        const patchVisibility = mesh && batch.patchBounds
            ? classifyPatchBounds(state, this.transformMatrix, batch.patchBounds) : ClipVolume.Intersecting;
        if (patchVisibility === ClipVolume.Outside) {
            this.clipCache.forget(slot);
            return;
        }
        // Intersecting patch grids have long strips. Reuse the shader's GE
        // visibility checks when no CPU rasterization or feedback is needed.
        const packedPatch = batch.patchBounds && patchVisibility !== ClipVolume.Inside && mesh &&
            !this.preciseBlending && !this.commands.dynamicEffects && primType === PrimitiveType.Triangles &&
            drawIndices.length >= minPatchStripIndices && state.clipPlane.enabled && !rasterizableTriangles &&
            !feedback && !keepColor && !state.clearing && !nativeBlend?.clearStencilOnDepthFail &&
            framebufferStencilBits !== 4 && !this.frame.smallDepth
            ? packTriangleList(drawIndices, this.primitiveIndexScratch, Math.floor(input.length / vs.size)) : undefined;
        const drawStrip = pullStrip || packedPatch !== undefined;
        const skipClip = drawStrip || patchVisibility === ClipVolume.Inside;
        const cacheClip = mesh && !skipClip && drawIndices.length > 16;
        if (!cacheClip) this.clipCache.forget(slot);
        const filtered = skipClip ? undefined : cacheClip ? this.clipCache.clip(slot, state, this.transformMatrix, vs, input, primType, drawIndices, rasterizableTriangles) :
            clipPrimitives(state, this.transformMatrix, vs, input, primType, drawIndices, rasterizableTriangles);
        let rasterized: RasterizedPrimitiveBatch | undefined;
        // A one-host-pixel line can vanish when a scaled target is sampled
        // again. Expand GE pixels just as for floating-point lines.
        const scaledLine = vs.transform2D && this.frame.ratio > 1 && vs.position === NumericEnum.Short &&
            (vs.color === ColorEnum.Color8888 || (!vs.hasColor && !(state.data[Op.ANTIALIASENABLE] & 1))) &&
            !batch.immediate && !vs.hasWeight && !textured && !state.clearing && !state.stencil.enabled;
        if ((rasterizable || scaledLine) && !fog && linePrimitive) {
            const visible = filtered?.indices ?? drawIndices, type = filtered?.primitive ?? primType;
            if (vs.transform2D) {
                rasterized = this.rasterizeLineBatch(input, vs, visible, type);
            } else {
                const projected = projectLines(state, this.transformMatrix, vs, input, type, visible);
                if (projected) {
                    rasterized = this.rasterizeLineBatch(projected, vs, this.pointIndices(projected.length / vs.size), PrimitiveType.Lines);
                }
            }
        } else if (rasterizableTriangles && vs.transform2D && !state.culling.enabled) {
            rasterized = this.rasterizeTriangleBatch(input, vs, drawIndices, primType, depth);
        } else if (rasterizableTriangles && !vs.transform2D &&
            (filtered?.crossesNear || (drawIndices.length <= 12 && (fog || depth || largeViewport)))) {
            // Keep larger meshes on the GPU. Small batches can use the GE's fixed-point fog and depth planes.
            const projected = projectTriangles(state, this.transformMatrix, vs, input, filtered?.primitive ?? primType,
                filtered?.indices ?? drawIndices, rasterizableFog ? this.worldViewMatrix : undefined);
            if (projected) {
                const triangleFog = projected.fog ? {factors: projected.fog, color: state.data[Op.FCOL]} : undefined;
                rasterized = this.rasterizeTriangleBatch(projected.vertices, vs, this.pointIndices(projected.vertices.length / vs.size),
                    PrimitiveType.Triangles, depth, filtered?.crossesNear || largeViewport, triangleFog);
            }
        }
        if (rasterized) {
            input = rasterized.pixels;
            if (!vs.transform2D) {
                vs = this.clippedVertexFormat.copyFrom(vs);
                vs.transform2D = true;
                vs.value |= 1 << 23;
            }
        }
        const clipped = rasterized ?? filtered;
        if (clipped && !clipped.indices.length) return;

        let vertices: ArrayBufferView = input;
        if (projectedSprite || morph || rasterized) {
            if (projectedSprite) {
                const viewport = state.viewport;
                const spriteViewport = {x: viewport.x, y: viewport.y, width: viewport.width, height: viewport.height,
                    offsetX: state.offset.x, offsetY: state.offset.y};
                vertices = this.projectedSprites.expand(input, vs, this.transformMatrix, spriteViewport, bones,
                    lighting ? this.carriedNormal : undefined, textureProjection ? {
                        state: state.texture, carriedNormal: this.carriedNormal, carriedTexcoord: this.carriedTexcoord,
                    } : undefined, spriteSource);
            } else if (isSprite) {
                const sprites = new Uint8Array(input.byteLength * 2);
                SpriteExpander.forVertexInfo(vs)(input, sprites, input.byteLength / (2 * vs.size));
                vertices = sprites;
            }
        }
        const stride = batch.immediate ? immediateVertexStride : !projectedSprite ? vs.size : lighting ? ProjectedSpriteBuffer.litStride :
            spriteSource ? ProjectedSpriteBuffer.withSourceStride : ProjectedSpriteBuffer.stride;
        const positionOffset = projectedSprite ? ProjectedSpriteBuffer.positionOffset : vs.positionOffset;
        const textureOffset = projectedSprite ? ProjectedSpriteBuffer.textureOffset : vs.textureOffset;
        const colorOffset = projectedSprite ? ProjectedSpriteBuffer.colorOffset : vs.colorOffset;

        const drawPrimitive = clipped?.primitive ?? primType;
        const triangle = drawPrimitive >= PrimitiveType.Triangles && drawPrimitive <= PrimitiveType.TriangleFan;
        const line = drawPrimitive === PrimitiveType.Lines || drawPrimitive === PrimitiveType.LineStrip;
        const flat = (triangle || line) && state.shadeModel === ShadingModelEnum.Flat;
        const plane = batch.immediate ? batch.immediateColorPlane :
            batch.indexCount === 3 && triangle && !flat && vs.hasColor && !vs.hasWeight && !lighting &&
            !(vs.transform2D && vs.position === NumericEnum.Byte) ? this.triangleColorPlane(input, vs, drawIndices) : undefined;
        const normalProjection = textureProjection && vs.hasNormal &&
            state.texture.textureProjectionMapMode === TextureProjectionMapMode.GU_NORMALIZED_NORMAL;
        const directTexture = textured && (vs.transform2D || state.texture.textureMapMode === TextureMapMode.GU_TEXTURE_COORDS) && vs.hasTexture &&
            (!state.texture.mipmapMaxLevel || state.texture.levelMode === TextureLevelMode.Auto);
        if (mesh && directTexture && blending && !lighting && !state.stencil.enabled && !this.preciseBlending &&
            this.frame.ratio > 1 && primType === PrimitiveType.TriangleStrip && drawIndices.length === 4 &&
            !(state.data[Op.ANTIALIASENABLE] & 1) && this.transformMatrix[3] === 0 && this.transformMatrix[7] === 0 &&
            this.transformMatrix[11] === 0 && this.emptyHudStrip(input, vs, drawIndices)) return;
        const texturePlanes = !drawStrip && !vs.hasWeight && !batch.immediate && !(vs.transform2D && vs.position === NumericEnum.Byte) &&
            triangle && (normalProjection || directTexture)
            ? this.triangleTexturePlanes(input, vs, clipped?.indices ?? drawIndices, drawPrimitive, normalProjection) : undefined;
        const spriteMip = state.texture.mipmap;
        const spriteTexturePlane = throughSprite && textured && vs.hasTexture && !morph && !batch.immediate &&
            vs.position !== NumericEnum.Byte && spriteMip.rowStride > 0;
        const params = this.commands.params;
        const texture = state.texture;
        const resident = textured ? getResidentTexture(batch) as ResidentFramebufferTexture | undefined : undefined;
        const magnify = this.textureScaling !== 'off' && textured && this.enableBilinear && this.visibleWidth > 480 &&
            !this.preciseBlending && !resident && !texture.mipmapMaxLevel && !Memory.isVramAddress(spriteMip.address);
        const fanXbrz = drawPrimitive === PrimitiveType.TriangleFan && magnify && this.textureScaling === 'xbrz' &&
            alphaBlend && blending && !state.stencil.enabled && !state.colorTest.enabled;
        const sampling = texturePlanes && vs.transform2D && (drawPrimitive === PrimitiveType.TriangleStrip || fanXbrz) &&
            this.frame.ratio > 1 && !this.preciseBlending && this.enableBilinear
            ? scaledQuadSampling(input, vs, clipped?.indices ?? drawIndices, texture, drawPrimitive) : undefined;
        const pixelMappedGrid = vs.transform2D && drawPrimitive === PrimitiveType.TriangleStrip && directTexture &&
            this.frame.ratio > 1 && !this.preciseBlending && this.enableBilinear && !batch.immediate && !vs.hasWeight && !morph &&
            pixelMappedPaletteGrid(input, vs, clipped?.indices ?? drawIndices, texture);
        let planes = spriteTexturePlane ? this.spriteTexturePlanes.build(input, vs,
            Math.min(spriteMip.textureWidth, spriteMip.rowStride), spriteMip.textureHeight) : undefined;
        let elements = packedPatch ?? (pullStrip ? merged?.joined ?? drawIndices :
            primitiveIndices(drawPrimitive, clipped?.indices ?? drawIndices, flat, this.primitiveIndexScratch));
        // A hardware line is just one host sample wide at any resolution.
        // Keep the GE rasterizer for through lines and exact pixel coverage.
        const expandLines = line && mesh && this.frame.ratio > 1 && !this.preciseBlending && !state.clearing;
        const point = drawPrimitive === PrimitiveType.Points;
        const environment = textured && !vs.transform2D && !projectedSprite && texture.textureMapMode === TextureMapMode.GU_ENVIRONMENT_MAP;
        let effects = drawStrip ? Effect.CullStrip : 0;
        if (expandLines) effects |= Effect.CenteredLine;
        if (merged) effects |= Effect.StripUV;
        if (vs.transform2D) effects |= Effect.Through;
        if (projectedSprite) effects |= Effect.Projected;
        if (isSprite) effects |= Effect.Sprite;
        if (point) effects |= Effect.Point;
        if (triangle) effects |= Effect.Triangle;
        if (flat) effects |= Effect.Flat;
        if (lighting) effects |= Effect.Lighting;
        if (fog && !rasterized?.includesFog) effects |= Effect.Fog;
        if (environment) effects |= Effect.Environment;
        if (textureProjection) effects |= Effect.Projection;
        if (batch.immediate) effects |= Effect.Immediate;
        if (plane) effects |= Effect.ColorPlane;
        if (texturePlanes) effects |= Effect.TexturePlane;
        if (projectedSprite && directTexture && this.frame.ratio > 1 && !this.preciseBlending && this.enableBilinear &&
            blending && texture.hasClut && texture.hasAlpha && !texture.mipmapMaxLevel &&
            texture.filterMinification === 1 && texture.filterMagnification === 1) {
            effects |= Effect.AtlasQuads;
        }
        if (vs.transform2D && drawPrimitive === PrimitiveType.TriangleStrip && directTexture &&
            this.frame.ratio > 1 && !this.preciseBlending && this.enableBilinear &&
            !texture.mipmapMaxLevel && !batch.immediate && !vs.hasIndex && !morph &&
            vs.texture !== NumericEnum.Byte && vs.position !== NumericEnum.Byte &&
            quadStrips(drawIndices)) {
            if (texture.hasClut && drawIndices.length > 4) {
                params.int('textureBounds', 0);
                effects |= Effect.AtlasQuads;
            } else if (!sampling?.pixelMapped && !Memory.isVramAddress(spriteMip.address) &&
                (texture.hasClut || (texture.wrapU === WrapMode.Clamp && texture.wrapV === WrapMode.Clamp))) {
                // A single paletted strip can scroll a subrectangle with
                // REPEAT set. panelBounds rejects UVs that actually wrap.
                const bounds = panelBounds(input, vs, drawIndices, texture);
                if (bounds) {
                    params.int('textureBounds', bounds.x.lo, bounds.y.lo, bounds.x.hi, bounds.y.hi);
                    effects |= Effect.AtlasQuads;
                }
            }
        }
        if (spriteTexturePlane) effects |= Effect.SpritePlane;
        if (spriteTexturePlane && this.frame.ratio > 1 && !texture.mipmapMaxLevel && vs.texture !== NumericEnum.Byte) {
            if (feedback && !blending) effects |= Effect.MaskedSprite;
            else if (!this.preciseBlending && this.frame.colorStride >= drawWidth) {
                // A wrapped texture normally goes through RAM. Keep the same
                // texel centers when its visible rows fit in a GPU snapshot.
                if (!resident || (spriteMip.address & (Memory.EDRAM_SIZE - 1)) + spriteMip.sizeInBytes > Memory.EDRAM_SIZE) {
                    effects |= Effect.ScaledSprite;
                }
            }
        }
        if (magnify) {
            if (sampling?.pixelMapped) {
                params.int('textureBounds', sampling.x, sampling.y, sampling.endX, sampling.endY);
                effects |= Effect.Magnify;
            } else if ((effects & Effect.ScaledSprite) || (!vs.transform2D && triangle)) {
                effects |= Effect.Magnify;
            }
        }
        const reconstruction = this.textureScaling === 'anime4k' ? 'anime4k' : 'xbrz';
        let factor = 0;
        if (effects & Effect.Magnify) {
            if (this.textureScaling === 'xbrz') factor = this.visibleWidth > 960 ? 4 : 2;
            if (this.textureScaling === 'anime4k') factor = 2;
        }
        const canCopyScaledDisplay = spriteTexturePlane && !this.preciseBlending && this.frame.ratio > 1 && !feedback && !depth;
        let fullDisplayCopy: boolean | undefined;
        let displayCopy: GPUTextureView | undefined;
        if (resident && canCopyScaledDisplay &&
            !state.alphaTest.enabled && !state.colorTest.enabled && !(effects & Effect.ScaledSprite)) {
            const white = texture.effect === TextureEffect.Modulate && !vs.hasColor &&
                (state.data[Op.MATERIALAMBIENT] & 0xffffff) === 0xffffff;
            const nearest = !blending && !state.stencil.enabled && !texture.filterMinification && !texture.filterMagnification &&
                ((!texture.hasAlpha && (texture.effect === TextureEffect.Decal || texture.effect === TextureEffect.Replace)) ||
                    (format === PixelFormat.RGBA_5650 && white));
            // An opaque source-over grid samples exactly at texel centers.
            // Keep the original stencil operation and dither on the destination.
            const opaque = white && !texture.hasAlpha && !texture.fragment2X && blending && alphaBlend &&
                (state.data[Op.MATERIALALPHA] & 255) === 255 && !vs.hasWeight && !vs.hasIndex &&
                texture.filterMinification === 1 && texture.filterMagnification === 1 &&
                (!state.stencil.enabled || (state.stencil.func === TestFunctionEnum.Always &&
                    state.stencil.zpass === StencilOperationEnum.Replace));
            if ((nearest || opaque) && (fullDisplayCopy = copiesDisplay(input, vs, pageX))) {
                displayCopy = this.frame.displayCopyView(spriteMip.address, resident);
            }
        }
        const reconstructionRegion = factor && reconstruction === 'xbrz' && planes && (effects & Effect.ScaledSprite)
            ? spriteReconstructionRegion(input, vs, planes, texture) : undefined;
        const bilinear = this.enableBilinear && !sampling?.pixelMapped && !pixelMappedGrid && !displayCopy;
        const image = textured ? this.textures.bindTexture(params, state, bilinear, data, batch,
            displayCopy ?? (resident && this.commands.residentTexture(resident)), factor, displayCopy ? this.frame.ratio : 1,
            reconstruction, reconstructionRegion) : undefined;
        if (image && bilinear && canCopyScaledDisplay && !(effects & Effect.Magnify) && !texture.mipmapMaxLevel &&
            ((texture.filterMinification & 1) || texture.filterMagnification) && spriteMip.sampledWidth >= lcdWidth &&
            spriteMip.sampledHeight >= drawHeight && Memory.isVramAddress(spriteMip.address) &&
            (fullDisplayCopy ??= copiesDisplay(input, vs, pageX))) {
            // A 1:1 LCD copy samples texel centers on PSP. Extra host samples
            // next to the top or bottom edge can reach rows outside the LCD.
            params.clampTextureRows(drawHeight);
        }
        const biases = batch.mipBiasOffset === undefined ? undefined :
            new Int32Array(data, batch.mipBiasOffset, Math.floor(input.length / vs.size));
        // Scaled triangles use WebGPU coverage and share a draw when their
        // fragments do not need a fresh copy of the destination per triangle.
        const bufferedPlanes = this.commands.canBufferTexturePlanes && texturePlanes && texturePlanes.length > 1 && texturePlanes.length * 3 === elements.length &&
            !textureProjection && !this.preciseBlending && this.frame.ratio > 1 && !colorFeedback && !state.clearing &&
            framebufferStencilBits !== 4 && !biases && !merged && !planes && !rasterized
            ? this.packTexturePlanes(texturePlanes, sampling?.sliceEnd ?? 0) : undefined;
        // A weighted blur can draw hundreds of overlapping through sprites.
        // Combine only unit RGB addition, keeping the PSP's integer modulation per tap.
        const additiveBatch = this.commands.canPackAdditiveSprites && this.frame.ratio >= 4 && this.stats.presentedFrames >= 30 &&
            planes && drawPrimitive === PrimitiveType.Sprites && elements.length >= 128 * 6 && resident && !biases && !state.clearing && !depth &&
            !state.stencil.enabled && !state.alphaTest.enabled && !state.colorTest.enabled && !state.dithering.enabled &&
            !this.preciseBlending && this.enableColors && this.enableBilinear && !colorMask && !feedback &&
            nativeBlend?.component.operation === 'add' && nativeBlend.component.srcFactor === 'one' &&
            nativeBlend.component.dstFactor === 'one' && format === PixelFormat.RGBA_8888 &&
            texture.effect === TextureEffect.Modulate && !texture.fragment2X && !texture.mipmapMaxLevel &&
            texture.filterMagnification === 1 && (texture.filterMinification & 1) &&
            !vs.hasWeight && vs.position === NumericEnum.Short && vs.color === ColorEnum.Color8888
            ? packAdditiveSpriteTaps(input, elements, planes, vs, this.frame.colorStride) : undefined;
        const additivePipeline = additiveBatch && this.commands.prepareAdditiveSpritePipeline(
            pipelineState(state, drawPrimitive, nativeBlend?.component, 0));
        if (additiveBatch && additivePipeline) {
            vertices = additiveBatch.vertices;
            elements = additiveBatch.indices;
            planes = additiveBatch.planes;
        }
        const geometry = this.commands.load(vertices, elements, bufferedPlanes ?? biases ?? merged?.uv ?? planes, image);
        if (biases) effects |= Effect.StripBias;
        if (image) params.int('mip', texture.mipmapMaxLevel, texture.levelMode,
            biases ? geometry.plane : texture.mipmapBias, (texture.filterMinification >>> 1) & 1);
        if (image) effects |= Effect.Textured;
        if (colorFeedback) effects |= Effect.Feedback;
        if (stencilOnlyBlend) effects |= Effect.StencilBlend;
        if (nativeBlend?.alphaAdd) effects |= Effect.AlphaAdd;
        if (nativeBlend?.doubleAlphaAdd) effects |= Effect.DoubleAlphaAdd;
        if (nativeBlend?.scaleDestination) effects |= Effect.ScaleDestination;
        if (nativeBlend?.fixedSource !== undefined) effects |= Effect.FixedSource;
        if (state.dithering.enabled) effects |= Effect.Dither;
        if (depth) effects |= Effect.Depth;
        if (!vs.hasWeight && state.clipPlane.enabled) effects |= Effect.ClampDepth;

        const extra = drawStrip || expandLines ? geometry.indexStart : batch.immediate ? immediateColorFogOffset : geometry.plane;
        params.int('geometry', geometry.start, merged ? geometry.plane : stride, extra, effects);
        // The dynamic shader reads the buffered-plane selector from expansion.w.
        if (this.commands.dynamicEffects) {
            params.float('expansion', 0, 0, 0, additivePipeline ? additiveBatch!.planeStride : bufferedPlanes ? 1 : 0);
        }
        params.int('offsets', positionOffset, textureOffset, colorOffset, vs.normalOffset);
        params.int('formats', vs.position, vs.texture, vs.color, vs.normal);
        const weights = !projectedSprite && this.enableSkinning ? vs.realWeightCount : 0;
        params.int('weights', weights, vs.weightOffset, vs.weightSize, vs.weight);
        for (let i = 0; i < weights; i++) params.matrix('bones', state.skinning.boneMatrices[i], i);
        params.matrix('mvp', vs.transform2D ? this.transformMatrix2d : this.transformMatrix);
        const {viewport, offset, depthTest, alphaTest, colorTest} = state;
        // Guest through-mode vertices use the full depth range. Use the original
        // vertex mode because software rasterization can also produce screen coordinates.
        const clipDepthRange = !state.vertex.transform2D && !state.clearing;
        params.float('depth', viewport.depth, viewport.z, clipDepthRange ? depthTest.minZ : 0, clipDepthRange ? depthTest.maxZ : 65535);
        params.float('viewport', viewport.width, viewport.height, viewport.x, viewport.y);
        const width = Math.abs(viewport.width * 2), height = Math.abs(viewport.height * 2);
        const capacity = this.frame.capacity;
        params.float('screen', (projectedSprite ? viewport.width * 2 : width) / drawWidth,
            (projectedSprite ? -viewport.height * 2 : height) / capacity,
            (viewport.x - offset.x) * 2 / drawWidth - 1, 1 - (viewport.y - offset.y) * 2 / capacity);
        const ratio = this.frame.ratio;
        // A shared edge must land on the same subpixel regardless of batch
        // size, vertex format or whether the draw has a GE texture plane.
        const unbiased = (triangle && !this.preciseBlending) || (texturePlanes && !textureProjection) ||
            (!vs.transform2D && !line && vs.position === NumericEnum.Float) || projectedSprite || point;
        const step = unbiased || expandLines ? 0 : 1 / 16;
        const x = throughSprite ? 0 : line ? step : -step;
        // WebGPU covers the top/left edges of a primitive. Keep sprite edges on
        // their exact subpixels and put integer lines inside the addressed row.
        const y = throughSprite ? 0 : line ? -step : step;
        params.float('bias', 2 * x / ((vs.transform2D ? drawWidth : width || 1) * ratio),
            2 * y / ((vs.transform2D ? capacity : height || 1) * ratio), x, y);
        params.int('alphaTest', !state.clearing && alphaTest.enabled ? alphaTest.func : TestFunctionEnum.Always,
            alphaTest.value, alphaTest.mask);
        params.int('colorTest', !state.clearing && colorTest.enabled ? colorTest.func : TestFunctionEnum.Always,
            colorTest.value & colorTest.mask, colorTest.mask);
        const clearStencil = !!nativeBlend?.clearStencilOnDepthFail;
        const mirrorAlpha = clearStencil ? 0 : nativeBlend?.component.srcFactor === 'dst-alpha' ? state.stencil.funcRef : -1;
        params.int('framebuffer', state.clearing || !blending || blendFramebuffer || format === PixelFormat.RGBA_4444 ? format :
            PixelFormat.RGBA_8888, Number(blendReadsStencil), mirrorAlpha, Number(clearStencil));
        const rgb = (name: 'fixSource' | 'fixDest' | 'writeMask' | 'textureEnv', value: number) =>
            params.int(name, value & 255, (value >>> 8) & 255, (value >>> 16) & 255);
        if (colorFeedback) {
            params.int('blend', blend.functionSource, blend.functionDestination, blendFramebuffer ? blend.equation : -1, logicOp);
            rgb('fixSource', state.data[Op.SFIX]);
            rgb('fixDest', state.data[Op.DFIX]);
            rgb('writeMask', colorMask);
        } else if (nativeBlend?.fixedSource !== undefined) {
            rgb('fixSource', nativeBlend.fixedSource);
        }
        if (state.dithering.enabled) {
            params.int('dither', state.data[Op.DTH0], state.data[Op.DTH1], state.data[Op.DTH2], state.data[Op.DTH3]);
        }
        if (plane) {
            params.int('colorBase', ...plane.base);
            params.int('colorDx', ...plane.dx);
            params.int('colorDy', ...plane.dy);
        }
        if (textured) {
            params.float('carriedUV', this.carriedTexcoord[0], this.carriedTexcoord[1]);
            params.int('textureMode', texture.effect, Number(texture.hasAlpha), texture.fragment2X ? 2 : 1, Number(this.enableColors));
            rgb('textureEnv', state.data[Op.TEC]);
            if (textureProjection) params.matrix('texMatrix', texture.matrix.subarray(0,12));
            else {
                const width = Math.min(spriteMip.textureWidth,spriteMip.rowStride);
                const matrix = this.texMat;
                mat4.identity(matrix);
                if (vs.transform2D) {
                    matrix[0] = 1 / width;
                    matrix[5] = 1 / spriteMip.textureHeight;
                } else if (texture.textureMapMode === TextureMapMode.GU_TEXTURE_COORDS) {
                    const uRatio = spriteMip.textureWidth / width;
                    matrix[0] = texture.scaleU * uRatio;
                    matrix[5] = texture.scaleV;
                    matrix[12] = texture.offsetU * uRatio;
                    matrix[13] = texture.offsetV;
                }
                params.matrix('texMatrix', matrix);
            }
        }
        this.vertexEffects(vs, effects);
        const pipeline = pipelineState(state, drawPrimitive, nativeBlend?.component,
            this.preciseBlending || this.commands.dynamicEffects ? 0 : effects);
        if (bufferedPlanes && !this.commands.dynamicEffects) pipeline.shader = 'texturePlanes';
        if (keepColor) pipeline.writeMask = 0;
        if (rasterized?.primitive === PrimitiveType.Triangles) pipeline.cullMode = 'none';

        if (clearStencil) {
            this.commands.copyDepthStencil();
            pipeline.depthCompare = 'always';
        }
        if (expandLines) {
            pipeline.expandLines = true;
            pipeline.topology = 'triangle-list';
            pipeline.cullMode = 'none';
        }
        const stencilBits = state.clearing && (state.clearFlags & Clear.Stencil) ? framebufferStencilBits : 0;
        const reference = stencilBits ? this.clearStencilAlpha(input, vs, stride, stencilBits) : stencilReference(state);
        const nibble = framebufferStencilBits === 4 ? this.unconditionalStencilStep() : 0;
        const wrap = throughSprite && !depth && !state.clearing && this.frame.colorStride < drawWidth;
        const regions = this.regions(wrap, pageX);
        // A gapless, opaque LCD copy replaces the entire RGB565 page. Restoring
        // its previous contents would resolve VRAM and expand it on the CPU.
        if (displayCopy && !blending && !colorMask && logicOp === 3 && !vs.hasWeight && !vs.hasIndex &&
            pageX !== undefined && regions.length === 1 && elements.length * 2 * vs.size === input.length * 3) {
            this.frame.prepareDisplayOverwrite(regions[0].rect);
        }
        const groupSprites = throughSprite && !this.preciseBlending && !nibble && !texturePlanes && regions[0]?.left === 0 &&
            (feedback ? !wrap && !morph && vs.position === NumericEnum.Short && elements.length > 6 &&
                regions.length === 1 && !regions[0].row : wrap);
        const spriteView = (wrap || groupSprites) && !batch.immediate && !vs.hasWeight
            ? new DataView(vertices.buffer, vertices.byteOffset, vertices.byteLength) : undefined;
        const groupedBounds = spriteView && groupSprites
            ? unwrappedSpriteBounds(spriteView, vs, elements, ratio, this.frame.colorStride, regions[0].rect, feedback) : undefined;
        let writtenRows: Rect | undefined;
        let depthClear: Framebuffer['depthClear'];
        if (throughSprite && !wrap && !batch.immediate && !vs.hasWeight &&
            vs.position !== NumericEnum.Byte && elements.length === 6 && regions.length === 1) {
            const region = regions[0];
            region.rect = clipThroughSpriteRows(region.rect, vertices, vs, elements, ratio);
            if (!region.rect.height) return;
            if (state.clearing && depth && !morph && !region.left && !region.row && this.frame.allowLazyReadback) {
                depthClear = throughDepthClear(region.rect, vertices, vs, elements, ratio);
                if (!this.preciseBlending && this.drawRatio === 1) this.frame.beginSmallDepth(depthClear);
            }
        } else if (projectedSprite && !this.preciseBlending && regions.length === 1 &&
            (elements.length === 6 || this.frame.colorStride < drawWidth)) {
            const region = regions[0];
            writtenRows = clipProjectedSpriteRows(region.rect, vertices, stride, viewport.height,
                viewport.y - offset.y + region.row, ratio, viewport.width, viewport.x - offset.x);
            if (!writtenRows.height) return;
        }
        if (depth && !state.clearing && !depthTest.mask && this.frame.smallDepth) {
            const buffer = this.frame.smallDepth;
            const clip = state.clipPlane, bounds = buffer.rect;
            const scissor = {left: clip.left, top: clip.top, right: clip.drawRight + 1, bottom: clip.drawBottom + 1};
            const alpha = state.alphaTest;
            // These fixed-function states let the depth pass use only vertex
            // position and provoking alpha. Anything else stays on WebGPU.
            const supported = !wrap && !batch.immediate && !morph && !vs.transform2D && !vs.hasWeight &&
                !rasterized && primType === PrimitiveType.Triangles && vs.position === NumericEnum.Float &&
                vs.color === ColorEnum.Color8888 && state.shadeModel === ShadingModelEnum.Flat && this.enableColors &&
                !textured && !state.stencil.enabled && !colorTest.enabled && depthTest.func === TestFunctionEnum.GreaterOrEqual &&
                alpha.enabled && alpha.func === TestFunctionEnum.Greater && alpha.value === 0 && alpha.mask === 255 &&
                (!lighting || (!!(state.materialUpdate & 1) && state.lightning.ambientLightColor.a === 1)) &&
                scissor.left >= bounds.left && scissor.top >= bounds.top &&
                scissor.right <= bounds.right && scissor.bottom <= bounds.bottom;
            const projected = supported && projectTriangles(state, this.transformMatrix, vs, input, primType, drawIndices);
            if (!projected || !buffer.draw(projected.vertices, vs, scissor)) this.frame.smallDepth = undefined;
        }
        // Probes and post-processing strips often keep the LCD scissor on much smaller
        // targets. Limit VRAM ownership, leaving the actual scissor unchanged.
        if ((primType === PrimitiveType.TriangleStrip || point) && vs.transform2D && !this.preciseBlending &&
            !batch.immediate && !vs.hasWeight && !morph && !rasterized && !texturePlanes &&
            drawIndices.length <= 128 && regions.length === 1 && regions[0].left === 0) {
            const view = new DataView(input.buffer, input.byteOffset, input.byteLength);
            const bounds = throughVertexBounds(view, vs, drawIndices, 0, ratio, drawIndices.length, point);
            writtenRows = clipWrappedSprite(regions[0].rect, bounds, 0, 0);
            if (point && !writtenRows) return;
        }
        // A HUD quad or scratch sprite can have a scissor wider than the
        // image. Through sprites have no horizontal bias.
        else if (vs.transform2D && !batch.immediate && !vs.hasWeight && !morph && !wrap && !rasterized &&
            (throughSprite || (triangle && ratio > 1 && !this.preciseBlending)) &&
            elements.length === 6 && regions.length === 1 && !regions[0].left) {
            const rect = regions[0].rect;
            const narrow = throughSprite && this.frame.colorStride < drawWidth;
            if (narrow || (this.frame.colorStride === drawWidth && rect.x < lcdWidth * ratio && rect.x + rect.width > lcdWidth * ratio)) {
                const view = new DataView(input.buffer, input.byteOffset, input.byteLength);
                const bounds = throughVertexBounds(view, vs, elements, 0, ratio);
                if (bounds && bounds.right <= lcdWidth * ratio) {
                    writtenRows = {...rect, width: Math.max(0, (narrow ? bounds.right : lcdWidth * ratio) - rect.x)};
                }
            }
        }
        const projected = colorFeedback && mesh && triangle && ratio > 1 && !this.preciseBlending &&
            viewport.width && viewport.height && Math.abs(viewport.x) <= 4096 && Math.abs(viewport.y) <= 4096 &&
            regions.length === 1 && !regions[0].left && !regions[0].row
            ? this.projectedFeedbackBounds(input, vs, elements, ratio) : undefined;
        const throughFeedback = colorFeedback && blending && format === PixelFormat.RGBA_5650 && !this.preciseBlending &&
            triangle && vs.transform2D && vs.position === NumericEnum.Short && !batch.immediate && !vs.hasWeight &&
            !morph && !rasterized && (!texturePlanes || ratio > 1) && !(state.data[Op.ANTIALIASENABLE] & 1) &&
            regions.length === 1 && !regions[0].left && !regions[0].row
            ? new DataView(input.buffer, input.byteOffset, input.byteLength) : undefined;
        const throughFeedbackRect = (rect: Rect, start: number, count: number) => {
            const bounds = throughFeedback && throughVertexBounds(throughFeedback, vs, elements, start, ratio, count);
            // Pad the copy by one host pixel for clip-space rounding. Drawing keeps the original scissor.
            return bounds ? clipWrappedSprite(rect, {
                left: bounds.left - 1, right: bounds.right + 1, top: bounds.top - 1, bottom: bounds.bottom + 1,
            }, 0, 0) : rect;
        };
        // An RGB565 color mask preserves the packed bits it reads, even when
        // the next triangle overlaps. With no blend or logic op reading the
        // writable bits, the entire draw can share the original destination.
        const sharedMask = colorFeedback && !this.preciseBlending && format === PixelFormat.RGBA_5650 &&
            triangle && !blending && logicOp === 3;
        const preservedMask = sharedMask ? colorMask : 0;
        let primitive = 0;
        const draw = (start: number, count: number, copiedDestination = false) => {
            if (texturePlanes && !bufferedPlanes) {
                const {components: [s,t,q], raster} = texturePlanes[primitive++];
                params.int('textureBase', s.base,t.base,q.base);
                params.int('textureDx', s.dx,t.dx,q.dx);
                params.int('textureDy', s.dy,t.dy,q.dy);
                params.float('textureScale', s.scale,t.scale,q.scale,sampling?.sliceEnd);
                if (raster) {
                    const {coverage: [a,b,c], expansion, rightEdge} = raster;
                    if (expansion) {
                        const {ids, x, y, centerX, centerY, amount} = expansion;
                        params.int('vertexIds', ids[0],ids[1],ids[2]);
                        params.float('vertexX', x[0],x[1],x[2]);
                        params.float('vertexY', y[0],y[1],y[2]);
                        params.float('expansion', centerX,centerY,amount);
                    } else params.float('expansion', 0);
                    params.int('edgeBase', a.base,b.base,c.base,rightEdge ? -1 : 1);
                    params.int('edgeX', a.x,b.x,c.x);
                    params.int('edgeY', a.y,b.y,c.y);
                }
            }
            const bounds = groupedBounds ?? projected?.bounds(start, count) ??
                (wrap && spriteView && throughVertexBounds(spriteView, vs, elements, start, ratio));
            for (const region of regions) {
                const {left, row} = region;
                const rect = bounds ? clipWrappedSprite(region.rect, bounds, left * ratio, row * ratio) : region.rect;
                if (!rect) continue;
                params.float('pixel', ratio, this.frame.height, left, -row);
                if (colorFeedback && !copiedDestination) {
                    const copy = throughFeedbackRect(rect, start, count);
                    if (!copy) continue;
                    this.commands.feedback(copy, blendReadsStencil, preservedMask);
                }
                // A draw rejected before encoding leaves the current clear intact.
                if (pipeline.depthWriteEnabled && count) this.frame.depthClear = depthClear;
                if (nibble) this.drawNibble(pipeline, rect, start, count, nibble);
                else this.commands.draw(pipeline, rect, start, count, reference ?? 0, nativeBlend?.constant, drawStrip,
                    writtenRows, preservedMask, additivePipeline);
                if (reference === undefined) {
                    // Clear sprites with varying alpha supply stencil values per pixel.
                    for (let bit = 1 << (8 - stencilBits); bit < 256; bit <<= 1) {
                        if (state.data[Op.PMSKA] & bit) continue;
                        const expanded = expandStencilBits(bit, stencilBits);
                        params.int('alphaTest', TestFunctionEnum.Always, 0, 0, bit);
                        this.commands.draw({...pipeline, writeMask: 0, depthWriteEnabled: false,
                            stencilWriteMask: expanded}, rect, start, count, expanded);
                    }
                    params.int('alphaTest', TestFunctionEnum.Always);
                }
            }
        };
        const boundedMask = sharedMask && !!projected?.bounds(0, elements.length);
        if (sharedMask && !boundedMask && texturePlanes && elements.length >= 6 && regions.length === 1) {
            this.commands.feedback(regions[0].rect, false, preservedMask);
            for (let i = 0; i + 3 <= elements.length; i += 3) draw(i, 3, true);
            return merged?.skipped;
        }
        // Non-overlapping geometry can also share the destination snapshot.
        const sharedFeedback = colorFeedback && ((sharedMask && !boundedMask && !texturePlanes) || !!groupedBounds || (mesh && !this.preciseBlending &&
            primType === PrimitiveType.TriangleStrip && !texturePlanes && !nibble &&
            isDisjointScreenGrid(state, vs, input, drawIndices, this.transformMatrix)));
        if (stencilOnlyBlend) this.commands.copyDepthStencil(true);
        if (colorFeedback && !sharedFeedback && !this.preciseBlending && (!texturePlanes || throughFeedback) &&
            !nibble && !morph && !vs.hasWeight && !batch.immediate && primType === PrimitiveType.TriangleStrip &&
            vs.transform2D && vs.position === NumericEnum.Short && elements.length >= 6 && elements.length <= 64 * 3) {
            const drawGroup = texturePlanes ? (start: number, count: number) => {
                // Disjoint triangles share the copy but still use their own texture planes.
                const copy = throughFeedbackRect(regions[0].rect, start, count);
                if (!copy) {
                    primitive += count / 3;
                    return;
                }
                this.commands.feedback(copy, blendReadsStencil, preservedMask);
                for (let i = start; i < start + count; i += 3) draw(i, 3, true);
            } : draw;
            if (drawThroughStrip(input, vs, elements, drawGroup)) return;
        }
        if (projected && !sharedFeedback && !nibble && !blendReadsStencil && reference !== undefined &&
            !(state.data[Op.ANTIALIASENABLE] & 1) && elements.length >= 6) {
            const scissor = regions[0].rect;
            const group: {start: number; rect: Rect}[] = [];
            const flush = () => {
                if (group.length === 0) return;
                const first = group[0].start, count = group.length * 3;
                if (group.length === 1 || !texturePlanes) draw(first, count);
                else {
                    const rect = clipWrappedSprite(scissor, projected.bounds(first, count), 0, 0)!;
                    this.commands.feedback(rect, false, preservedMask);
                    for (const {start} of group) draw(start, 3, true);
                }
                group.length = 0;
            };
            for (let start = 0; start + 3 <= elements.length; start += 3) {
                const bounds = projected.bounds(start, 3);
                const rect = bounds && clipWrappedSprite(scissor, bounds, 0, 0);
                if (!rect) {
                    flush();
                    draw(start, 3);
                    continue;
                }
                if (group.length === 16 || (!sharedMask && group.some(previous =>
                    rect.x < previous.rect.x + previous.rect.width && previous.rect.x < rect.x + rect.width &&
                    rect.y < previous.rect.y + previous.rect.height && previous.rect.y < rect.y + rect.height &&
                    !projected.shareEdge(start, previous.start)))) flush();
                group.push({start, rect});
            }
            flush();
        } else if ((colorFeedback && !sharedFeedback) || nibble || (texturePlanes && !bufferedPlanes) || (wrap && !groupedBounds)) {
            if (rasterized?.lineEnds) {
                let start = 0;
                for (const end of rasterized.lineEnds) {
                    if (end > start) draw(start, end - start);
                    start = end;
                }
            } else {
                const count = isSprite ? 6 : triangle ? 3 : point ? 1 : 2;
                for (let start = 0; start + count <= elements.length; start += count) draw(start, count);
            }
        } else draw(0, elements.length);
        return merged?.skipped;
    }

    private packTexturePlanes(planes: NonNullable<ReturnType<WebGpuPspDrawDriver['triangleTexturePlanes']>>, sliceEnd: number) {
        // Seven four-word rows, in the same order as the shader's interpolation record.
        const words = this.texturePlaneBuffer, scales = this.texturePlaneScales;
        for (let i = 0; i < planes.length; i++) {
            const {components: [s, t, q], raster} = planes[i];
            const {coverage: [a, b, c], rightEdge} = raster!;
            const at = i * texturePlaneWords;
            words[at] = s.base;
            words[at + 1] = t.base;
            words[at + 2] = q.base;
            words[at + 4] = s.dx;
            words[at + 5] = t.dx;
            words[at + 6] = q.dx;
            words[at + 8] = s.dy;
            words[at + 9] = t.dy;
            words[at + 10] = q.dy;
            scales[at + 12] = s.scale;
            scales[at + 13] = t.scale;
            scales[at + 14] = q.scale;
            scales[at + 15] = sliceEnd;
            words[at + 16] = a.base;
            words[at + 17] = b.base;
            words[at + 18] = c.base;
            words[at + 19] = rightEdge ? -1 : 1;
            words[at + 20] = a.x;
            words[at + 21] = b.x;
            words[at + 22] = c.x;
            words[at + 24] = a.y;
            words[at + 25] = b.y;
            words[at + 26] = c.y;
        }
        return words.subarray(0, planes.length * texturePlaneWords);
    }

    private readonly texMat = mat4.create();
    private vertexEffects(vs: VertexInfo, effects: number) {
        const {state, commands: {params}} = this;
        const color = (name: 'ambient' | 'globalAmbient' | 'diffuse' | 'specular' | 'emissive' | 'fogColor', c: Color) =>
            params.float(name,c.r,c.g,c.b,c.a);
        color('ambient', state.ambientModelColor);
        if (!(effects & (Effect.Fog | Effect.Lighting | Effect.Environment | Effect.Projection))) return;
        params.matrix('world', this.worldMatrix);
        params.matrix('view', this.viewMatrix);
        params.float('carriedNormal', this.carriedNormal[0], this.carriedNormal[1], this.carriedNormal[2]);
        params.float('fog', state.fog.far, state.fog.dist, state.lightning.specularPower);
        const enabledLights = effects & Effect.Lighting ? state.lightning.enabledMask : 0;
        params.int('lighting', vs.hasColor ? state.materialUpdate : 0, state.lightning.lightModel,
            Number(vs.reversedNormal), enabledLights);
        const {shadeU, shadeV, textureProjectionMapMode} = state.texture;
        params.int('shade', shadeU, shadeV, textureProjectionMapMode);
        if (effects & Effect.Fog) color('fogColor', state.fog.color);
        if (effects & Effect.Lighting) {
            color('globalAmbient', state.lightning.ambientLightColor);
            color('diffuse', state.diffuseModelColor);
            color('specular', state.specularModelColor);
            color('emissive', state.emissiveModelColor);
        }
        // Environment mapping also reads the selected disabled lights.
        const requiredLights = enabledLights | (effects & Effect.Environment ? (1 << shadeU) | (1 << shadeV) : 0);
        if (requiredLights) {
            for (const light of state.lightning.lights) {
                if (!(requiredLights & (1 << light.index))) continue;
                const i = light.index * 6;
                params.float('lights', light.px, light.py, light.pz, light.type, i);
                params.float('lights', light.dx, light.dy, light.dz, light.spotCutoff, i + 1);
                params.float('lights', light.constantAttenuation, light.linearAttenuation, light.quadraticAttenuation, light.spotExponent, i + 2);
                const a = light.ambientColor, d = light.diffuseColor, s = light.specularColor;
                params.float('lights', a.r,a.g,a.b,0,i + 3);
                params.float('lights', d.r,d.g,d.b,light.kind,i + 4);
                params.float('lights', s.r,s.g,s.b,1,i + 5);
            }
        }
    }

    private regions(wrap: boolean, pageX?: number) {
        const {frame, state} = this;
        const scissor = state.clipPlane;
        const origin = pageX ?? 0;
        const limit = pageX === undefined ? drawWidth : Math.min(lcdWidth, frame.colorStride - pageX);
        const left = Math.max(0, scissor.left - origin), top = scissor.top;
        const right = Math.min(limit, scissor.drawRight + 1 - origin);
        const rows = Math.max(drawHeight, frame.rows);
        const bottom = Math.min(rows, scissor.drawBottom + 1);
        const stride = wrap ? frame.colorStride : drawWidth;
        const regions = [];
        for (let row = Math.floor(left / stride); row * stride < right; row++) {
            // Beyond the color pitch the GE continues at the start of the next row.
            const start = row * stride;
            const x = Math.max(0, left - start) * frame.ratio;
            const y = (top + row) * frame.ratio;
            const width = Math.min(stride, right - start) * frame.ratio - x;
            const height = Math.min(wrap ? frame.rows : rows, bottom + row) * frame.ratio - y;
            if (width > 0 && height > 0) regions.push({rect: {x,y,width,height}, left: start + origin, row});
        }
        return regions;
    }

    private drawNibble(pipeline: PipelineState, rect: Rect, first: number, count: number, step: number) {
        // RGBA4444 keeps the low copy available for comparisons while the high nibble changes.
        this.commands.draw({...pipeline, stencil: undefined, stencilWriteMask: 0}, rect, first, count, 0);
        const mask = (~this.state.data[Op.PMSKA] >>> 4) & 15;
        const update: PipelineState = {...pipeline, writeMask: 0, depthCompare: 'always', depthWriteEnabled: false,
            stencilReadMask: 15, stencil: {compare: 'equal', passOp: 'invert'}};
        for (let old = 0; old < 16; old++) {
            const next = Math.max(0, Math.min(15,old + step));
            update.stencilWriteMask = ((old ^ next) & mask) << 4;
            if (update.stencilWriteMask) this.commands.draw(update,rect,first,count,old);
        }
        update.stencil = {compare: 'equal', passOp: 'replace'};
        for (let bit = 1; bit < 16; bit <<= 1) {
            if (!(mask & bit)) continue;
            update.stencilReadMask = bit << 4;
            update.stencilWriteMask = bit;
            this.commands.draw(update,rect,first,count,0);
            this.commands.draw(update,rect,first,count,bit * 17);
        }
    }
}
