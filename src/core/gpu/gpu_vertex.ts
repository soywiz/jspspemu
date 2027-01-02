import "../../emu/global"
import {ArrayBufferUtils} from "../../global/utils";
import {MathUtils} from "../../global/math";
import {getMemoryInstance, Memory} from "../memory";
import {PixelConverter, PixelFormat} from "../pixelformat";
import {alignSpriteSpan, GeTriangleSetup} from "./gpu_math";
import type {DisplayFrameBuffer} from "../display";
import {GpuState, NumericEnum, PrimitiveType, TextureEffect, TextureLevelMode, TextureMapMode, TextureState, VertexInfo, WrapMode} from "./gpu_state";
import {GpuOpCodes as Op} from "./gpu_opcodes";
import type {ImmediateColorPlane} from "./gpu_immediate";
import type {TransferRenderer} from "./gpu_transfer";

export const maxTexturePlaneTriangles = 16;

// Filtered 3D meshes can use hardware interpolation across the entire
// strip. Leave pixel-aligned blits on their own GE texture planes.
export function isFilteredMipStrip(state: GpuState, format: VertexInfo) {
    const texture = state.texture;
    return !format.hasIndex && !format.hasWeight && !format.transform2D && format.realMorphingVertexCount === 1 &&
        format.hasPosition && format.hasTexture && state.clipPlane.enabled && state.depthTest.enabled &&
        state.isTextured && texture.textureMapMode === TextureMapMode.GU_TEXTURE_COORDS &&
        texture.mipmapMaxLevel > 0 && (texture.filterMinification & texture.filterMagnification & 1) !== 0;
}

export function writeTriangleIndices(output: Uint32Array, offset: number, indices: Uint8Array | Uint16Array | Uint32Array,
                                     type: PrimitiveType, start: number, triangle: number, base = 0) {
    const first = start + (type === PrimitiveType.Triangles ? triangle * 3 : triangle);
    const swap = type === PrimitiveType.TriangleStrip && (triangle & 1) !== 0;
    output[offset] = base + indices[type === PrimitiveType.TriangleFan ? start : first + Number(swap)];
    output[offset + 1] = base + indices[first + Number(!swap)];
    output[offset + 2] = base + indices[first + 2];
}

const enum SpriteVID {
	TL = 0,
	BR = 1,
	TR = 2,
	BL = 3,
}

// 0 - 2
// | X |
// 3 - 1

type SpriteExpanderFunc = (input:Uint8Array, output:Uint8Array, count:number) => void;

export class SpriteExpander {
	static cache = new Map<number, SpriteExpanderFunc>();
	
	static forVertexInfo(vi: VertexInfo):SpriteExpanderFunc {
        const hash = vi.hash;
        if (!this.cache.has(hash)) {
			this.cache.set(hash, <SpriteExpanderFunc>(0, eval)(`(function read_${vi.describe()}(input, output, count) { ${this.readAllCode(vi)} })`));
		}
		return this.cache.get(hash)!;
	}
	
	static readAllCode(vi: VertexInfo) {
        let code = `"use strict";`;
        const rotateTexture = vi.transform2D && vi.hasTexture &&
            (vi.position === NumericEnum.Short || vi.position === NumericEnum.Float);

		// A GE view can end before the last vertex, or start at a byte address
		// unsuitable for the word-copy path. Copy only the supplied bytes in that case.
		code += `const inputSize = count * ${vi.size * 2};
if (input.byteLength < inputSize${vi.align >= 4 ? ' || (input.byteOffset & 3)' : ''}) {
    const padded = new Uint8Array(inputSize);
    padded.set(input.subarray(0, inputSize));
    input = padded;
}
const i8 = input;
`;
		if (vi.align >= 4) {
			code += `const i32 = new Uint32Array(input.buffer, input.byteOffset, inputSize / 4);\n`;
		}
		code += `const o8  = new Uint8Array(output.buffer, output.byteOffset);\n`;
		if (vi.align >= 2) {
			code += `const o16 = new Uint16Array(output.buffer, output.byteOffset);\n`;
			if (vi.align >= 4) {
				code += `const o32 = new Uint32Array(output.buffer, output.byteOffset);\n`;
			}
		}
		if (rotateTexture) code += `const positions = new DataView(output.buffer, output.byteOffset);\n`;
		code += `let i = 0, o = 0;\n`;
		code += `for (let n = 0; n < count; n++) {\n`;
		code += this.readOneCode(vi, rotateTexture);
		code += `}\n`;
		return code;
	}
	
	private static readOneCode(vi: VertexInfo, rotateTexture: boolean) {
        let code = '';
        const vsize = vi.size;

        const CONVV = [null, 'o8', 'o16', 'o32'];
        const CONVS = [0, 0, 1, 2];

        const COLV = [null, null, null, null, 'o16', 'o16', 'o16', 'o32']; // ColorEnum
        const COLS = [0, 0, 0, 0, 1, 1, 1, 2];

        function _get(vid:SpriteVID, type: NumericEnum, offset:number, component:number) {
			return `${CONVV[type]}[((o + ${offset + vsize * +vid}) >> ${CONVS[type]}) + ${component}]`;
		}

		function getColor(vid:SpriteVID) { return `${COLV[vi.color]}[((o + ${vi.colorOffset + vsize * +vid}) >> ${COLS[vi.color]})]`; }
		function getP_(vid:SpriteVID, n:number) { return _get(vid, vi.position, vi.positionOffset, n); }
		function getN_(vid:SpriteVID, n:number) { return _get(vid, vi.normal, vi.normalOffset, n); }
		function getT_(vid:SpriteVID, n:number) { return _get(vid, vi.texture, vi.textureOffset, n); }

		function copy_(vidTo:SpriteVID, vidFrom:SpriteVID, n:number) {
            const out: string[] = [];
            if (vi.hasPosition) out.push(`${getP_(vidTo, n)} = ${getP_(vidFrom, n)};`);
			if (vi.hasNormal) out.push(`${getN_(vidTo, n)} = ${getN_(vidFrom, n)};`);
			if (vi.hasTexture) out.push(`${getT_(vidTo, n)} = ${getT_(vidFrom, n)};`);
			return out.join('\n');
		}
		
		function copyX(vidTo:SpriteVID, vidFrom:SpriteVID) { return copy_(vidTo, vidFrom, 0); }
		function copyY(vidTo:SpriteVID, vidFrom:SpriteVID) { return copy_(vidTo, vidFrom, 1); }
		function copyColor(vidTo:SpriteVID, vidFrom:SpriteVID) { return vi.hasColor ? `${getColor(vidTo)} = ${getColor(vidFrom)};\n` : ''; }
		
        // A four-byte stride can still describe vertices aligned to only two bytes.
        const vsizex2 = vsize * 2
        if (vi.align >= 4) {
            for (let n = 0; n < vsizex2 / 4; n++) {
                const n4 = n * 4
                code += `o32[(o + ${n4}) >> 2] = i32[(i + ${n4}) >> 2]; o32[(o + ${n4 + vsizex2}) >> 2] = i32[(i + ${n4}) >> 2];\n`
            }
        } else {
            for (let n = 0; n < vsizex2; n++) {
                code += `o8[o + ${n}] = i8[i + ${n}]; o8[o + ${n + vsizex2}] = i8[i + ${n}];\n`
            }
        }
        const TL = SpriteVID.TL;
        const BR = SpriteVID.BR;

        code += copyX(SpriteVID.TR, BR);
		code += copyY(SpriteVID.TR, TL);
		code += copyX(SpriteVID.BL, TL);
		code += copyY(SpriteVID.BL, BR);	
		if (rotateTexture) {
			const read = vi.position === NumericEnum.Short ? 'getInt16' : 'getFloat32';
			const position = (vertex: SpriteVID, axis: number) =>
				`positions.${read}(o + ${vsize * vertex + vi.positionOffset + axis * vi.positionSize}, true)`;
			// The GE exchanges the mixed UV corners when the screen axes run in opposite directions.
			code += `if ((${position(BR, 0)} - ${position(TL, 0)}) * (${position(BR, 1)} - ${position(TL, 1)}) < 0) {\n`;
			code += `${getT_(SpriteVID.TR, 0)} = ${getT_(TL, 0)}; ${getT_(SpriteVID.TR, 1)} = ${getT_(BR, 1)};\n`;
			code += `${getT_(SpriteVID.BL, 0)} = ${getT_(BR, 0)}; ${getT_(SpriteVID.BL, 1)} = ${getT_(TL, 1)};\n}\n`;
		}
		code += copyColor(SpriteVID.TL, BR);
		code += copyColor(SpriteVID.TR, BR);
		code += copyColor(SpriteVID.BL, BR);
		
		code += `i += ${vsize * 2};\n`;
		code += `o += ${vsize * 4};\n`;
		return code;
		//vertexInfo.size
	}
}

export function readVertexComponent(data: DataView, offset: number, type: NumericEnum, unsigned = false) {
	switch (type) {
		case NumericEnum.Byte: return unsigned ? data.getUint8(offset) : data.getInt8(offset);
		case NumericEnum.Short: return unsigned ? data.getUint16(offset, true) : data.getInt16(offset, true);
		case NumericEnum.Float: return data.getFloat32(offset, true);
		default: return 0;
	}
}

export function skinVertex(output: Float32Array, data: DataView, offset: number, format: VertexInfo,
                           bones: Float32Array[], x: number, y: number, z: number, w: 0 | 1) {
    const scale = format.weight === NumericEnum.Byte ? 128 : format.weight === NumericEnum.Short ? 32768 : 1;
    output.fill(0, 0, 3);
    for (let index = 0; index < format.realWeightCount; index++) {
        const weight = readVertexComponent(data, offset + format.oneWeightOffset(index), format.weight, true) / scale;
        const bone = bones[index];
        for (let axis = 0; axis < 3; axis++) {
            output[axis] += weight * (bone[axis] * x + bone[axis + 3] * y + bone[axis + 6] * z + bone[axis + 9] * w);
        }
    }
}

export function readVertexNormal(output: Float32Array, data: DataView, offset: number,
                                 format: VertexInfo, bones?: Float32Array[]) {
    const source = offset + format.normalOffset;
    const scale = format.normal === NumericEnum.Byte ? 128 : format.normal === NumericEnum.Short ? 32768 : 1;
    const x = readVertexComponent(data, source, format.normal) / scale;
    const y = readVertexComponent(data, source + format.normalSize, format.normal) / scale;
    const z = readVertexComponent(data, source + 2 * format.normalSize, format.normal) / scale;
    if (bones && format.hasWeight) {
        skinVertex(output, data, offset, format, bones, x, y, z, 0);
    } else {
        output[0] = x;
        output[1] = y;
        output[2] = z;
    }
}

export interface OptimizedDrawBufferDataTransfer {
	data: number;
	datasize: number;
	indices: number;
	indicesCount: number;
}

export interface OptimizedBatchTransfer {
	stateOffset: number;
    localState?: Uint32Array;
    screenTile?: boolean;
    patchBounds?: Float32Array;
	immediate?: boolean;
	immediateColorPlane?: ImmediateColorPlane;
	primType: PrimitiveType;
	dataLow: number, dataHigh: number,
	indexLow: number, indexHigh: number,
	indexCount: number,
	textureLow: number, textureHigh: number,
	mipmapRanges?: {offset: number, length: number}[],
    mipBiasOffset?: number,
	clutLow: number, clutHigh: number
}

export function batchState(buffer: ArrayBuffer, batch: OptimizedBatchTransfer) {
    return batch.localState ?? new Uint32Array(buffer, batch.stateOffset, GpuState.contextSize / 4);
}

export interface BatchesTransfer {
	buffer: ArrayBuffer;
	data: OptimizedDrawBufferDataTransfer;
	batches: OptimizedBatchTransfer[];
}

interface DrawGeometry {
    vertices: Uint8Array<ArrayBuffer>;
    indices: Uint32Array<ArrayBuffer>;
}

interface DrawGeometryPool {
    borrowed?: DrawGeometry;
    spare?: DrawGeometry;
}

const geometryPools = new WeakMap<OptimizedDrawBuffer, DrawGeometryPool>();
const transferGeometry = new WeakMap<BatchesTransfer, {
    pool: DrawGeometryPool;
    storage: DrawGeometry;
    views: DrawGeometry;
}>();

export interface DisplayFrameState {
    // Supplied by the restored display registers, outside the saved transfer.
    scanout?: DisplayFrameBuffer;
    transfer: BatchesTransfer | null;
    normal: Float32Array;
    texcoord: Float32Array;
    transferNormal: Float32Array;
    transferTexcoord: Float32Array;
}

// Host textures live outside the guest state graph. The original bytes can be
// recovered from their immutable framebuffer snapshot for a save state.
export interface ResidentTextureSource {
    read(): Uint8Array;
    retain(): void;
    release(): void;
}

interface BatchRenderer extends TransferRenderer {
    captureTexture(texture: TextureState, endRow?: number, skipWrappedRow?: boolean, firstRow?: number): ResidentTextureSource | undefined;
    readonly fastMeshBatching?: boolean;
    readonly enableBilinear?: boolean;
    readonly enableColors?: boolean;
    readonly fastTextureScale?: number;
}

export interface TextureFootprint {
    endRow: number;
    bytes: number;
    filtered?: boolean;
    wrappedRow?: number;
    destination?: {right: number; bottom: number};
    groupable?: false;
}

const screenRows: TextureFootprint = {endRow: 272, bytes: 272 * 512 * 4};
const identityTransform = [1,0,0, 0,1,0, 0,0,1, 0,0,0];
const identityProjection = [1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1];
const unitProjection = [1,0,0,0, 0,1,0,0, 0,0,1,1, 0,0,0,0];

export function hasIdentityWorldView(state: GpuState) {
    return identityTransform.every((v, i) => state.worldMatrix[i] === v && state.viewMatrix[i] === v);
}

function hasUnitProjection(state: GpuState) {
    return hasIdentityWorldView(state) && unitProjection.every((v, i) => state.projectionMatrix[i] === v);
}

// A constant-depth grid can run left to right on one row and back on the
// next. Independent X and Y transforms preserve the order of its edges.
function disjointOrthoRows(view: DataView, format: VertexInfo, indices: Uint32Array, mvp: ArrayLike<number>) {
    if (mvp[1] !== 0 || mvp[2] !== 0 || mvp[3] !== 0 || mvp[4] !== 0 || mvp[6] !== 0 ||
        mvp[7] !== 0 || mvp[11] !== 0 || mvp[15] !== 1) return false;
    const position = (i: number) => indices[i] * format.size + format.positionOffset;
    let top = 0, bottom = 0, z = 0, lastX = 0, direction = 0;
    for (let i = 0; i < indices.length; i += 2) {
        let a = position(i);
        if (a + 12 > view.byteLength) return false;
        const x = view.getFloat32(a, true), y = view.getFloat32(a + 4, true);
        if (!Number.isFinite(x) || !Number.isFinite(y)) return false;
        if (!i) z = view.getFloat32(a + 8, true);
        if (view.getFloat32(a + 8, true) !== z) return false;
        const nextRow = i > 0 && y === bottom;
        if (nextRow) {
            // Three identical positions join the strips without covering a pixel.
            if (!direction || x !== lastX || i + 2 >= indices.length) return false;
            a = position(++i);
            if (a + 12 > view.byteLength || view.getFloat32(a, true) !== x ||
                view.getFloat32(a + 4, true) !== y || view.getFloat32(a + 8, true) !== z) return false;
        }
        if (i + 1 >= indices.length) return false;
        const b = position(i + 1);
        if (b + 12 > view.byteLength || view.getFloat32(b, true) !== x || view.getFloat32(b + 8, true) !== z) return false;
        const y1 = view.getFloat32(b + 4, true);
        if (!i || nextRow) {
            if (!Number.isFinite(y1) || y1 >= y) return false;
            top = y;
            bottom = y1;
            direction = 0;
        } else {
            if (top !== y || bottom !== y1 || x === lastX) return false;
            const step = Math.sign(x - lastX);
            if (direction && direction !== step) return false;
            direction = step;
        }
        lastX = x;
    }
    return direction !== 0;
}

// Each pair spans the same column at a strictly decreasing Y. Degenerate
// connectors may start a new column only to the right of the previous one.
// Thus every sample is covered at most once, including shared raster edges.
export function isDisjointScreenGrid(state: GpuState, format: VertexInfo, input: Uint8Array, indices: Uint32Array,
                                     mvp?: ArrayLike<number>) {
    if (indices.length < 4 || format.transform2D || format.position !== NumericEnum.Float ||
        format.hasWeight || format.realMorphingVertexCount !== 1) return false;
    const view = new DataView(input.buffer, input.byteOffset, input.byteLength);
    if (!hasUnitProjection(state)) return !!mvp && disjointOrthoRows(view, format, indices, mvp);
    if (indices.length & 1) return false;
    let left = -1, right = -1, previousY = 0;
    for (let i = 0; i < indices.length; i += 2) {
        const connector = i > 0 && indices[i] === indices[i - 1];
        if (connector) {
            if (i + 3 >= indices.length || indices[i + 1] !== indices[i + 2]) return false;
            i += 2;
        }
        const a = indices[i] * format.size + format.positionOffset;
        const b = indices[i + 1] * format.size + format.positionOffset;
        if (Math.max(a, b) + 12 > view.byteLength) return false;
        const x0 = view.getFloat32(a, true), x1 = view.getFloat32(b, true), y = view.getFloat32(a + 4, true);
        if (view.getFloat32(a + 8, true) !== 1 || view.getFloat32(b + 8, true) !== 1 ||
            view.getFloat32(b + 4, true) !== y || Math.abs(y) > 1) return false;
        if (!i || connector) {
            if (!(right <= x0 && x0 < x1 && x1 <= 1)) return false;
            left = x0;
            right = x1;
        } else if (x0 !== left || x1 !== right || y >= previousY) return false;
        previousY = y;
    }
    return true;
}

// A screen-sized image can share the unused rows of a power-of-two texture
// with another render target. Only accept tiles whose vertical mapping is exact.
function mapsScreenRows(state: GpuState, format: VertexInfo, vertices: Uint8Array) {
    const view = new DataView(vertices.buffer, vertices.byteOffset, vertices.byteLength);
    const stride = format.size;
    if (format.transform2D) {
        // A 2:1 reduction at 2x samples at half-texel centers. The bilinear
        // tap outside either edge has zero weight. Higher scales can cross it.
        const x = format.positionOffset, y = x + 2, v = format.textureOffset + 2;
        const top = view.getInt16(y, true), bottom = view.getInt16(stride + y, true);
        return view.getInt16(x, true) >= 0 && view.getInt16(x, true) < view.getInt16(stride + x, true) &&
            view.getInt16(stride + x, true) <= 512 &&
            top >= 0 && top < bottom && bottom <= 136 &&
            view.getUint16(v, true) === top * 2 && view.getUint16(stride + v, true) === bottom * 2;
    }

    const {texture, viewport, offset} = state;
    if (texture.textureMapMode !== TextureMapMode.GU_TEXTURE_COORDS || texture.scaleV !== 1 || texture.offsetV !== 0 ||
        texture.filterMinification || texture.filterMagnification || viewport.height !== -136 || viewport.y - offset.y !== 136 ||
        !hasUnitProjection(state)) return false;
    // At Z = W = 1 a nearest-filtered strip maps each screen row to
    // exactly one texel. Require horizontal, integer-aligned top and bottom.
    const y = (i: number) => 136 - 136 * view.getFloat32(i * stride + format.positionOffset + 4, true);
    const x = (i: number) => view.getFloat32(i * stride + format.positionOffset, true);
    if (x(0) !== x(2) || x(1) !== x(3) || x(0) >= x(1)) return false;
    if (y(0) !== y(1) || y(2) !== y(3) || y(0) >= y(2)) return false;
    for (let i = 0; i < 4; i++) {
        const row = y(i), pos = i * stride + format.positionOffset;
        if (!Number.isInteger(row) || row < 0 || row > 272 || view.getFloat32(pos + 8, true) !== 1 ||
            !(Math.abs(x(i)) <= 1) ||
            view.getFloat32(i * stride + format.textureOffset + 4, true) * 512 !== row) return false;
    }
    return true;
}
const batchRenderers = new WeakMap<OptimizedDrawBuffer, BatchRenderer>();
const textureMemory = new WeakMap<OptimizedDrawBuffer, Memory>();
// Larger index remaps are temporary renderer storage, outside save states.
const sparseVertexTables = new WeakMap<OptimizedDrawBuffer, {indices: Uint8Array; remap: Uint8Array}>();
// The cursor is host allocation state. Each batch owns its register view,
// including after a save is loaded without the original allocation cursor.
const lastContext = new WeakMap<OptimizedDrawBuffer, Uint32Array>();

const contextWords = GpuState.contextSize / Uint32Array.BYTES_PER_ELEMENT;
const initialContexts = 4;
const contextsPerPage = 32;

interface ContextPages {
    pages: ArrayBuffer[];
    transfers: number;
}

// Only the GE worker reuses these pages. A group can still be open in the
// decoder or retained by the renderer for replay after the decoder resets.
class ContextPagePool {
    private readonly small: ArrayBuffer[] = [];
    private readonly large: ArrayBuffer[] = [];
    private active?: ContextPages;
    private page?: ArrayBuffer;
    private offset = 0;

    capture(data: Uint32Array) {
        let page = this.page;
        if (!page || this.offset === page.byteLength) {
            const capacity = page ? contextsPerPage : initialContexts;
            const spare = page ? this.large : this.small;
            this.page = page = spare.pop() ?? new ArrayBuffer(capacity * GpuState.contextSize);
            const active = this.active ??= {pages: [], transfers: 0};
            active.pages.push(page);
            this.offset = 0;
        }
        const view = new Uint32Array(page, this.offset, contextWords);
        this.offset += GpuState.contextSize;
        view.set(data);
        return view;
    }

    retain() {
        const active = this.active;
        if (active) active.transfers++;
        return active;
    }

    release(contexts: ContextPages) {
        contexts.transfers--;
        if (contexts !== this.active && contexts.transfers === 0) this.recycle(contexts);
    }

    reset() {
        const active = this.active;
        this.active = undefined;
        this.page = undefined;
        if (active && active.transfers === 0) this.recycle(active);
    }

    private recycle(contexts: ContextPages) {
        for (const page of contexts.pages) {
            const small = page.byteLength === initialContexts * GpuState.contextSize;
            const spare = small ? this.small : this.large;
            if (spare.length < (small ? 4 : 64)) spare.push(page);
        }
    }
}

const contextPools = new WeakMap<OptimizedDrawBuffer, ContextPagePool>();
const transferContexts = new WeakMap<BatchesTransfer, {pool: ContextPagePool; contexts: ContextPages}>();

function captureContext(draw: OptimizedDrawBuffer, state: GpuState) {
    const pool = contextPools.get(draw);
    if (pool) return pool.capture(state.data);
    const last = lastContext.get(draw);
    const bytes = GpuState.contextSize;
    // Keep small submissions cheap, then allocate 64 KiB at a time for meshes.
    const next = last && last.byteOffset + 2 * bytes <= last.buffer.byteLength
        ? new Uint32Array(last.buffer, last.byteOffset + bytes, state.data.length)
        : new Uint32Array(new ArrayBuffer((last ? contextsPerPage : initialContexts) * bytes), 0, state.data.length);
    next.set(state.data);
    lastContext.set(draw, next);
    return next;
}

const residentTextures = new WeakMap<OptimizedBatch | OptimizedBatchTransfer, ResidentTextureSource>();
export function getResidentTexture(batch: OptimizedBatch | OptimizedBatchTransfer) { return residentTextures.get(batch); }

export function releaseResidentTexture(batch: OptimizedBatch | OptimizedBatchTransfer) {
    residentTextures.get(batch)?.release();
    residentTextures.delete(batch);
}

export class OptimizedDrawBufferTransfer {
    static geometry(transfer: BatchesTransfer) { return transferGeometry.get(transfer)?.views; }

    static release(transfer: BatchesTransfer) {
        transfer.batches.forEach(releaseResidentTexture);
        const contextLease = transferContexts.get(transfer);
        if (contextLease) {
            transferContexts.delete(transfer);
            contextLease.pool.release(contextLease.contexts);
        }
        const lease = transferGeometry.get(transfer);
        if (!lease) return;
        transferGeometry.delete(transfer);
        const {pool, storage} = lease;
        if (pool.borrowed === storage) pool.borrowed = undefined;
        else pool.spare = storage;
    }

	static buildBatchesTransfer(odb:OptimizedDrawBuffer, batches2:OptimizedBatch[], local: boolean | 'ge-worker' = false):BatchesTransfer {
		const chunks: { offset: number, size: number, data: ArrayBufferView }[] = [];
		let offset = 0;
		const batches:OptimizedBatchTransfer[] = [];
		
		function alloc(size: number) {
            const address = offset;
            offset += MathUtils.nextAligned(size, 16);
			return address;
		}
		
		function allocData(data: ArrayBufferView) {
			chunks.push({ offset: offset, size: data.byteLength, data: data });
			return alloc(data.byteLength);
		}

        const odbData = odb.getData();
        const odbIndices = odb.getIndices();
        let pool: DrawGeometryPool | undefined;
        if (local === 'ge-worker' && (odbData.length || odbIndices.length)) {
            pool = geometryPools.get(odb);
            if (!pool) geometryPools.set(odb, pool = {});
        }
        const reuseGeometry = pool && !pool.borrowed;
		const data:OptimizedDrawBufferDataTransfer = {
			data: reuseGeometry ? 0 : allocData(odbData), datasize: odbData.length,
			indices: reuseGeometry ? 0 : allocData(odbIndices), indicesCount: odbIndices.length,
		}

        // Keep contexts together even when consecutive draws change textures.
        // Restored batches or a partial replay can start anywhere in a page.
        // A local renderer keeps the register views until it releases the transfer.
        let stateOffset = local ? 0 : alloc(batches2.length * GpuState.contextSize);
        let context: typeof chunks[number] | undefined;
        function packContext(data: Uint32Array) {
            const start = stateOffset;
            if (context && context.data.buffer === data.buffer && context.data.byteOffset + context.size === data.byteOffset) {
                context.size += data.byteLength;
            } else {
                context = {offset: start, size: data.byteLength, data};
                chunks.push(context);
            }
            stateOffset += data.byteLength;
            return start;
        }

        const memorySegments = new Map<ArrayBufferLike, Map<number, {size: number; offset: number}>>();
        const paletteSegments = new Map<Uint8Array, number>();

        function allocMemoryData(data: Uint8Array|null) {
			if (data == null) return 0;
			let segments = memorySegments.get(data.buffer);
			if (!segments) memorySegments.set(data.buffer, segments = new Map());
			const previous = segments.get(data.byteOffset);
			if (previous?.size === data.byteLength) return previous.offset;
			const offset = allocData(data);
			segments.set(data.byteOffset, {size: data.byteLength, offset});
			return offset;
		}
		
		for (let batch of batches2) {
			const resident = getResidentTexture(batch);
			const textureData = batch.textureData ?? (local ? null : resident?.read() ?? null);
			const btl = allocMemoryData(textureData);
			const palette = batch.clutData;
			if (palette && !paletteSegments.has(palette)) paletteSegments.set(palette, allocData(palette));
			const bcl = palette ? paletteSegments.get(palette)! : 0;
            // Older snapshots stored only the bias and used one mode per batch.
            const levels = batch.mipLevels ?? batch.mipBiases?.map(bias => (bias << 2) | (batch.stateData[Op.TBIAS] & 3));
			const transfer = {
				stateOffset: local ? -1 : packContext(batch.stateData),
                localState: local ? batch.stateData : undefined,
                screenTile: batch.screenTile,
                patchBounds: batch.patchBounds,
				immediate: batch.immediate,
				immediateColorPlane: batch.immediateColorPlane,
				primType: batch.primType,
				dataLow: batch.dataLow,
				dataHigh: batch.dataHigh,
				indexLow: batch.indexLow,
				indexHigh: batch.indexHigh,
				indexCount: batch.indexCount,
				textureLow: btl,
				textureHigh: btl + (textureData?.length ?? 0),
				mipmapRanges: batch.mipmapData?.map(data => ({offset: allocMemoryData(data), length: data?.length ?? 0})),
                mipBiasOffset: levels && allocData(levels),
				clutLow: bcl,
				clutHigh: bcl + (batch.clutData ? batch.clutData.length : 0),
			};
			batches.push(transfer);
		}

        const buffer = new ArrayBuffer(offset);
		const bufferU8 = new Uint8Array(buffer)
		for (let chunk of chunks) {
            bufferU8.set(
                chunk.data instanceof Uint8Array && chunk.data.length === chunk.size ? chunk.data :
                    new Uint8Array(chunk.data.buffer, chunk.data.byteOffset, chunk.size),
                chunk.offset
            );
		}
		if (local) batches.forEach((batch, index) => {
			const source = getResidentTexture(batches2[index]);
			if (source) {
				source.retain();
				residentTextures.set(batch, source);
			}
		});
		
        const transfer = {buffer, data, batches};
        if (pool && reuseGeometry) {
            const storage = pool.borrowed = {vertices: odb.data, indices: odb.indices};
            transferGeometry.set(transfer, {pool, storage, views: {vertices: odbData, indices: odbIndices}});
        }
        if (local === 'ge-worker') {
            const contexts = contextPools.get(odb);
            const active = contexts?.retain();
            if (contexts && active) transferContexts.set(transfer, {pool: contexts, contexts: active});
        }
        return transfer;
	}

	static serialize(transfer: BatchesTransfer): BatchesTransfer {
		let size = transfer.buffer.byteLength;
		const copies: {offset: number; bytes: Uint8Array}[] = [];
        let data = transfer.data;
        const geometry = this.geometry(transfer);
        if (geometry) {
            const vertices = MathUtils.nextAligned(size, 16);
            const indices = MathUtils.nextAligned(vertices + geometry.vertices.byteLength, 16);
            copies.push({offset: vertices, bytes: geometry.vertices});
            copies.push({offset: indices, bytes: new Uint8Array(geometry.indices.buffer,
                geometry.indices.byteOffset, geometry.indices.byteLength)});
            data = {...data, data: vertices, indices};
            size = indices + geometry.indices.byteLength;
        }
		const batches = transfer.batches.map(batch => {
			const source = getResidentTexture(batch);
            const {localState} = batch;
            if (!source && !localState) return batch;
            const packed = {...batch};
            if (localState) {
                packed.stateOffset = MathUtils.nextAligned(size, 16);
                delete packed.localState;
                const bytes = new Uint8Array(localState.buffer, localState.byteOffset, localState.byteLength);
                copies.push({offset: packed.stateOffset, bytes});
                size = packed.stateOffset + bytes.byteLength;
            }
            if (!source) return packed;
			const bytes = source.read();
			packed.textureLow = size;
			copies.push({offset: size, bytes});
			size += bytes.byteLength;
            packed.textureHigh = size;
            return packed;
		});
		if (!copies.length) return transfer;
		const buffer = new ArrayBuffer(size);
		const output = new Uint8Array(buffer);
		output.set(new Uint8Array(transfer.buffer));
		for (const {offset, bytes} of copies) output.set(bytes, offset);
		return {...transfer, data, buffer, batches};
	}
}

export class OptimizedDrawBuffer {
	data = new Uint8Array(2 * 1024 * 1024);
	private indexedSpriteEndpoints = new Uint8Array(0);
    private readonly sparseIndices = new Uint16Array(16);
	private dataOffset = 0;
	// Keep the full 16-bit guest index range when expanding strips and sprites.
	// Use 32-bit elements so vertex 65535 of a full sprite batch remains drawable.
	indices = new Uint32Array(512 * 1024);
	private indexOffset = 0;
	private vertexIndex = 0;
	private batchDataOffset: number = 0;
	private batchIndexOffset: number = 0;
    private mipBiasRuns?: number[];

    constructor(memory?: Memory) {
        if (memory) textureMemory.set(this, memory);
    }

	setRenderer(renderer: BatchRenderer) {
		batchRenderers.set(this, renderer);
	}

    get renderer() { return batchRenderers.get(this); }

    reuseContextPages() {
        if (!contextPools.has(this)) contextPools.set(this, new ContextPagePool());
    }
	
	reset() {
		lastContext.delete(this);
        contextPools.get(this)?.reset();
        const pool = geometryPools.get(this);
        if (pool?.borrowed) {
            // The renderer may still be encoding or replaying the submitted draw.
            const spare = pool.spare;
            this.data = spare && spare.vertices.length >= this.data.length ? spare.vertices : new Uint8Array(this.data.length);
            this.indices = spare && spare.indices.length >= this.indices.length ? spare.indices : new Uint32Array(this.indices.length);
            pool.borrowed = pool.spare = undefined;
        }
		this.dataOffset = 0;
		this.indexOffset = 0;
		this.vertexIndex = 0;
		this.batchDataOffset = 0;
		this.batchIndexOffset = 0;
        this.mipBiasRuns = undefined;
	}
	
	getData() { return this.data.subarray(0, this.dataOffset); }
	getIndices() { return this.indices.subarray(0, this.indexOffset); }

    get batchIndexCount() { return this.indexOffset - this.batchIndexOffset; }
	
	get hasElements() {
		return this.dataOffset > this.batchDataOffset;
	}
	
    screenTile(state: GpuState, primitive: PrimitiveType, count: number, format: VertexInfo):
        {vertices: Uint8Array; footprint: TextureFootprint} | undefined {
        const sprite = primitive === PrimitiveType.Sprites && count === 2;
        const scale = batchRenderers.get(this)?.fastTextureScale;
        if ((!sprite && (primitive !== PrimitiveType.TriangleStrip || count !== 4)) || this.hasElements ||
            !state.isTextured || (scale !== 1 && scale !== 2 && scale !== 3 && scale !== 4)) return;
        const texture = state.texture, mip = texture.mipmap;
        if (!Memory.isVramAddress(mip.address) || texture.swizzled || texture.mipmapMaxLevel) return;
        const narrow = sprite && texture.pixelFormat === PixelFormat.RGBA_5650 &&
            state.drawPixelFormat === PixelFormat.RGBA_5650 && (state.frameBuffer.width & 0x7fc) === mip.rowStride &&
            !(mip.address & Memory.EDRAM_SIZE) && mip.rowStride <= 256 && mip.rowStride === mip.textureWidth &&
            (texture.wrapV === WrapMode.Clamp || mip.textureHeight === mip.sampledHeight) &&
            texture.filterMinification === 1 && texture.filterMagnification === 1;
        // The narrow RGB565 bound includes both linear filter taps at every
        // supported scale. The full-screen tile paths require 2× or 4×.
        if (!narrow && ((scale !== 2 && scale !== 4) || mip.textureHeight !== 512 || mip.textureWidth !== 512 || mip.rowStride !== 512 ||
            texture.pixelFormat !== (sprite ? PixelFormat.RGBA_8888 : PixelFormat.PALETTE_T32))) return;
        format.setState(state);
        const type = sprite ? NumericEnum.Short : NumericEnum.Float;
        if (format.transform2D !== sprite || format.position !== type || format.texture !== type ||
            format.hasWeight || format.hasIndex || format.realMorphingVertexCount !== 1) return;
        const memory = textureMemory.get(this), address = state.vertexAddress, size = count * format.size;
        if (!memory || Memory.isVramAddress(address) || !memory.isValidAddress(address) ||
            size > memory.availableAfterAddress(address)) return;
        // Validate and draw the same bytes even if the CPU is running concurrently.
        const vertices = memory.readGeBytes(address, size).slice();
        if (narrow) {
            const view = new DataView(vertices.buffer);
            const pos = format.positionOffset, uv = format.textureOffset + 2;
            const left = view.getInt16(pos, true), right = view.getInt16(pos + format.size, true);
            const top = view.getInt16(pos + 2, true), bottom = view.getInt16(pos + format.size + 2, true);
            const first = view.getUint16(uv, true), last = view.getUint16(uv + format.size, true);
            // Bilinear sampling can touch the texel at the far endpoint.
            // With repeat addressing, V=0 can also sample the last row.
            const pitch = mip.rowStride * 2;
            const endRow = Math.max(first, last) + 1;
            const bytes = endRow * pitch;
            const wrappedRow = texture.wrapV === WrapMode.Repeat && Math.min(first, last) === 0
                ? (mip.sampledHeight - 1) * pitch : undefined;
            const limit = wrappedRow === undefined ? bytes : wrappedRow + pitch;
            if (right <= Math.max(left, 0) || bottom <= Math.max(top, 0) ||
                Math.abs(last - first) !== bottom - top || endRow >= mip.sampledHeight ||
                (mip.address & (Memory.EDRAM_SIZE - 1)) + limit > Memory.EDRAM_SIZE) return;
            return {vertices, footprint: {endRow, bytes, filtered: true, wrappedRow, destination: {right, bottom}, groupable: false}};
        }
        if (!mapsScreenRows(state, format, vertices)) return;
        if (!sprite || scale === 2) return {vertices, footprint: screenRows};
        if (texture.filterMinification !== 1 || texture.filterMagnification !== 1) return;
        const view = new DataView(vertices.buffer);
        const vOffset = format.textureOffset + 2;
        const endRow = view.getUint16(format.size + vOffset, true) + 2;
        const pitch = mip.rowStride * 4;
        const wrappedRow = texture.wrapV === WrapMode.Repeat && view.getUint16(vOffset, true) === 0 ?
            (mip.sampledHeight - 1) * pitch : undefined;
        const corner = format.size + format.positionOffset;
        const destination = {right: view.getInt16(corner, true), bottom: view.getInt16(corner + 2, true)};
        return {vertices, footprint: {endRow, bytes: endRow * pitch, filtered: true, wrappedRow, destination}};
    }

    discardAntialiasLines(state: GpuState, primitive: PrimitiveType) {
        // Like PPSSPP's hardware renderer, skip AA + REPLACE lines that would
        // draw the mesh as a wireframe. Limit this to blended VRAM overlays in
        // fast mode. PRIM has already consumed the stream and saved its endpoint.
        if ((primitive !== PrimitiveType.Lines && primitive !== PrimitiveType.LineStrip) ||
            !state.lineSmoothState.enabled || state.texture.effect !== TextureEffect.Replace ||
            !state.isTextured || !state.blending.enabled || !Memory.isVramAddress(state.texture.mipmap.address) ||
            !batchRenderers.get(this)?.fastTextureScale) return false;
        this.dataOffset = this.batchDataOffset;
        this.indexOffset = this.batchIndexOffset;
        this.vertexIndex = 0;
        return true;
    }

    endMipBiasRun(bias: number, mode = TextureLevelMode.Auto) {
        const runs = this.mipBiasRuns ??= [];
        if (runs[runs.length - 2] !== this.vertexIndex) runs.push(this.vertexIndex, (bias << 2) | mode);
    }

	createBatch(state: GpuState, primType: PrimitiveType, footprint?: TextureFootprint) {
        const data = new OptimizedBatch(
            state, this, primType,
            this.batchDataOffset, this.dataOffset,
            this.batchIndexOffset, this.indexOffset, footprint
        );
        if (this.mipBiasRuns) {
            // Use vertex ranges so degenerate connectors and winding changes
            // do not consume bias entries. Preserve the final guest register.
            const runs = this.mipBiasRuns;
            this.endMipBiasRun(state.texture.mipmapBias, state.texture.levelMode);
            data.mipLevels = new Int32Array(this.vertexIndex);
            for (let i = 0, start = 0; i < runs.length; i += 2) {
                data.mipLevels.fill(runs[i + 1], start, runs[i]);
                start = runs[i];
            }
            this.mipBiasRuns = undefined;
        }
        this.dataOffset = this.batchDataOffset = (this.dataOffset + 15) & ~0xF;
		this.batchIndexOffset = this.indexOffset;
		this.vertexIndex = 0;
		return data;
	}

	addVertices(vertices:Uint8Array, vertexCount:number, verticesSize:number) {
		this.addVerticesData(vertices,  verticesSize);
		this.addVerticesIndices(vertexCount);
	}

	private reserveVertices(verticesSize: number) {
		const end = this.dataOffset + verticesSize;
		if (end > this.data.length) {
			const data = new Uint8Array(Math.max(end, this.data.length * 2));
			data.set(this.getData());
			this.data = data;
		}
	}

	addVerticesData(vertices:Uint8Array, verticesSize:number) {
		this.reserveVertices(verticesSize);
		const bytes = vertices.length <= verticesSize ? vertices : vertices.subarray(0, verticesSize);
		this.data.set(bytes, this.dataOffset);
		if (bytes.length < verticesSize) this.data.fill(0, this.dataOffset + bytes.length, this.dataOffset + verticesSize);
		this.dataOffset += verticesSize;
	}

	private reserveIndices(count: number) {
		const end = this.indexOffset + count;
		if (end > this.indices.length) {
			const buffer = new Uint32Array(Math.max(end, this.indices.length * 2));
			buffer.set(this.getIndices());
			this.indices = buffer;
		}
	}

	addVerticesIndices(vertexCount: number, stripReverse?: boolean) {
        let index = this.indexOffset;
        let vertex = this.vertexIndex;
        const count = index - this.batchIndexOffset;
        const connectors = stripReverse !== undefined && count > 0
            ? 2 + Number((count & 1) !== Number(stripReverse)) : 0;
        this.reserveIndices(vertexCount + connectors);
        const indices = this.indices;
        if (connectors) {
            indices[index++] = vertex - 1;
            indices[index++] = vertex;
            // An odd start flips winding without changing the last vertex of
            // each triangle. Use it when the guest switched front faces.
            if (connectors === 3) indices[index++] = vertex;
        }
        const end = vertex + vertexCount;
        for (; vertex < end; vertex++) indices[index++] = vertex;
        this.indexOffset = index;
        this.vertexIndex = vertex;
	}

	addTriangleFanIndices(vertexCount: number) {
		this.reserveIndices((vertexCount - 2) * 3);
		const anchor = this.vertexIndex;
		for (let vertex = 2; vertex < vertexCount; vertex++) {
			this.indices[this.indexOffset++] = anchor;
			this.indices[this.indexOffset++] = anchor + vertex - 1;
			this.indices[this.indexOffset++] = anchor + vertex;
		}
		this.vertexIndex += vertexCount;
	}

    addLineStripIndices(vertexCount: number) {
        this.reserveIndices((vertexCount - 1) * 2);
        const start = this.vertexIndex;
        for (let vertex = 1; vertex < vertexCount; vertex++) {
            this.indices[this.indexOffset++] = start + vertex - 1;
            this.indices[this.indexOffset++] = start + vertex;
        }
        this.vertexIndex += vertexCount;
    }

    repeatNextIndex() {
        this.reserveIndices(1);
        this.indices[this.indexOffset++] = this.vertexIndex;
    }

	addVerticesIndicesSprite(vertexCount:number) {
		this.reserveIndices(vertexCount * 3);
		for (let n = 0; n < vertexCount / 2; n++) {
			this.indices[this.indexOffset++] = this.vertexIndex + 3;
			this.indices[this.indexOffset++] = this.vertexIndex + 0;
			this.indices[this.indexOffset++] = this.vertexIndex + 2;
			this.indices[this.indexOffset++] = this.vertexIndex + 3;
			this.indices[this.indexOffset++] = this.vertexIndex + 2;
			this.indices[this.indexOffset++] = this.vertexIndex + 1;
			this.vertexIndex += 4;
		}
	}
	
	addVerticesDataSprite(vertices:Uint8Array, verticesSize:number, count:number, vi: VertexInfo) {
		const expandedSize = verticesSize * 2;
		this.reserveVertices(expandedSize);
		const func = SpriteExpander.forVertexInfo(vi)
        func(vertices, this.data.subarray(this.dataOffset), count / 2);
		this.dataOffset += expandedSize;
	}

    addSpriteVertices(vertices: Uint8Array, vertexCount: number, vi: VertexInfo) {
        const size = vertexCount * vi.size * vi.realMorphingVertexCount;
        this.addVerticesIndicesSprite(vertexCount);
        if (vi.transform2D && vi.realMorphingVertexCount === 1) this.addVerticesDataSprite(vertices, size, vertexCount, vi);
        else this.addVerticesData(vertices, size);
    }

    addIndexedSprites(vertices: Uint8Array, indices: Uint8Array | Uint16Array, vi: VertexInfo) {
        const count = indices.length & ~1;
        if (count === 0) return;
        const stride = vi.size * vi.realMorphingVertexCount;
        const size = count * stride;
        if (this.indexedSpriteEndpoints.length < size) this.indexedSpriteEndpoints = new Uint8Array(size);
        const endpoints = this.indexedSpriteEndpoints;
        for (let index = 0; index < count; index++) {
            const start = indices[index] * stride;
            const end = start + stride;
            if (end > vertices.length) endpoints.fill(0, index * stride, (index + 1) * stride);
            else ArrayBufferUtils.copy(vertices, start, endpoints, index * stride, stride);
        }
        this.addSpriteVertices(endpoints, count, vi);
    }
	
	addVerticesIndicesList(indices:Uint8Array | Uint16Array) {
        let max = 0;
        const ioffset = this.indexOffset;
        const end = ioffset + indices.length;
        this.reserveIndices(indices.length);
        for (let n = 0; n < indices.length; n++) {
            const v = indices[n];
            this.indices[ioffset + n] = v;
			max = Math.max(max, v);
		}
		max++;
		this.vertexIndex = max;
        this.indexOffset = end;
		return max;
	}
	
    // A small draw can reference distant vertices in a shared model. Keep
    // the bulk copy for dense or long draws.
    private packSparseVertices(vertices: Uint8Array, stride: number, indices: Uint8Array | Uint16Array) {
        if (indices.length > 128 || vertices.length <= 2 * indices.length * stride) return 0;
        let tables = sparseVertexTables.get(this);
        if (!tables) {
            tables = {indices: new Uint8Array(128), remap: new Uint8Array(65536)};
            sparseVertexTables.set(this, tables);
        }
        const remap = tables.remap;
        const packed = this.packedIndices(indices.length);
        this.reserveVertices(indices.length * stride);
        let count = 0;
        for (let i = 0; i < indices.length; i++) {
            const index = indices[i];
            let slot = remap[index];
            if (!slot) {
                const start = index * stride;
                for (let byte = 0; byte < stride; byte++) this.data[this.dataOffset++] = vertices[start + byte];
                slot = remap[index] = ++count;
            }
            packed[i] = slot - 1;
        }
        for (const index of indices) remap[index] = 0;
        return count;
    }

    private packedIndices(count: number) {
        return count <= this.sparseIndices.length ? this.sparseIndices : sparseVertexTables.get(this)!.indices;
    }

    addIndexedVertices(vertices: Uint8Array, stride: number, indices: Uint8Array | Uint16Array) {
        const count = this.packSparseVertices(vertices, stride, indices);
        if (!count) {
            this.addVerticesData(vertices, this.addVerticesIndicesList(indices) * stride);
            return;
        }
        this.reserveIndices(indices.length);
        const packed = this.packedIndices(indices.length);
        for (let i = 0; i < indices.length; i++) this.indices[this.indexOffset++] = packed[i];
        this.vertexIndex = count;
    }

    canBatchIndexedMesh(state: GpuState, format: VertexInfo, type: PrimitiveType, count: number) {
        if (count < 3 || count > 64 || this.vertexIndex >= 65536 || !format.hasPosition || format.transform2D ||
            format.realMorphingVertexCount !== 1 || state.clearing ||
            (type !== PrimitiveType.TriangleStrip && (type !== PrimitiveType.Triangles || count % 3 !== 0))) return false;
        const renderer = batchRenderers.get(this);
        if (!renderer?.fastMeshBatching) return false;
        // Weighted meshes already use hardware interpolation at every size.
        // For rigid geometry, only let filtered 3D strips use the large-mesh
        // interpolation path. Preserve GE texture planes for pixel-aligned blits.
        if (format.hasWeight) return true;
        const texture = state.texture;
        // Short strips with baked vertex colors can omit normals entirely.
        const coloredStrip = count <= 16 && format.hasColor && format.position === NumericEnum.Short &&
            format.texture === NumericEnum.Short;
        return type === PrimitiveType.TriangleStrip && format.hasTexture && (format.hasNormal || coloredStrip) &&
            state.clipPlane.enabled && state.depthTest.enabled && state.isTextured && renderer.enableBilinear === true &&
            texture.textureMapMode === TextureMapMode.GU_TEXTURE_COORDS && !texture.mipmapMaxLevel &&
            (texture.filterMinification & texture.filterMagnification & 1) !== 0;
    }

    addIndexedMesh(vertices: Uint8Array, stride: number, indices: Uint8Array | Uint16Array, type: PrimitiveType) {
        // VADDR and IADDR may change between PRIMs. Snapshot just the referenced
        // window and translate each strip independently to restart its winding.
        const triangles = type === PrimitiveType.Triangles ? indices.length / 3 : indices.length - 2;
        let count = this.packSparseVertices(vertices, stride, indices);
        let low = 0;
        if (count) {
            indices = this.packedIndices(indices.length);
        } else {
            let high = low = indices[0];
            for (let i = 1; i < indices.length; i++) {
                low = Math.min(low, indices[i]);
                high = Math.max(high, indices[i]);
            }
            count = high - low + 1;
            this.addVerticesData(vertices.subarray(low * stride), count * stride);
        }
        this.reserveIndices(triangles * 3);
        for (let i = 0; i < triangles; i++) {
            writeTriangleIndices(this.indices, this.indexOffset, indices, type, 0, i, this.vertexIndex - low);
            this.indexOffset += 3;
        }
        this.vertexIndex += count;
    }

    canJoinTriangleList(state: GpuState, format: VertexInfo, count: number) {
        // Keep small strips on the per-triangle texture plane path. Connectors
        // cost up to three indices per triangle, so only fold in short lists.
        return count > 0 && count <= 3 * maxTexturePlaneTriangles && count % 3 === 0 &&
            this.indexOffset - this.batchIndexOffset > maxTexturePlaneTriangles + 2 &&
            !format.hasIndex && !format.hasWeight && !format.transform2D && format.realMorphingVertexCount === 1 &&
            state.clipPlane.enabled && state.isTextured && state.drawPixelFormat !== PixelFormat.RGBA_4444 &&
            batchRenderers.get(this)?.fastMeshBatching === true;
    }

    canBatchMipmappedStrip(state: GpuState, format: VertexInfo) {
        const renderer = this.renderer;
        return renderer?.fastMeshBatching && renderer.enableBilinear && this.vertexIndex < 65536 &&
            isFilteredMipStrip(state, format);
    }

    joinTriangleStrip(reverse = false) {
        this.addVerticesIndices(0, reverse);
    }
}

export class OptimizedBatch {
	public stateData:Uint32Array;
    screenTile?: boolean;
    patchBounds?: Float32Array;
	public immediate?: boolean;
	public immediateColorPlane?: ImmediateColorPlane;
	public textureData:Uint8Array|null = null;
	public mipmapData?: (Uint8Array | null)[];
    mipLevels?: Int32Array;
    declare mipBiases?: Int32Array; // Legacy snapshots.
	public clutData: Uint8Array|null = null;
	public indexCount: number;
	
	constructor(
		state: GpuState,
		public drawBuffer: OptimizedDrawBuffer,
		public primType: PrimitiveType,
		public dataLow: number, public dataHigh: number,
		public indexLow: number, public indexHigh: number, footprint?: TextureFootprint
	) {
		this.stateData = captureContext(drawBuffer, state);
        if (footprint && footprint.groupable !== false) this.screenTile = true;
		this.indexCount = this.indexHigh - this.indexLow;
		if (state.isTextured) {
            const memory = textureMemory.get(drawBuffer) ?? getMemoryInstance();
            const mipmap = state.texture.mipmaps[0];
            const renderer = batchRenderers.get(drawBuffer);
            const scale = !footprint && renderer?.fastTextureScale;
            const blitRows = scale ? this.nearestBlitRows(state, scale) : undefined;
            const copyRows = primType === PrimitiveType.TriangleStrip && scale
                ? this.nearestStripRows(state, scale) : blitRows;
            const filteredRows = copyRows === undefined && primType === PrimitiveType.TriangleStrip && scale
                ? this.sampledThroughStripRows(state, scale) : undefined;
            const rows = renderer && (footprint?.endRow ?? copyRows ?? filteredRows ?? this.sampledTextureRows(state));
            const skipWrappedRow = footprint?.filtered ? footprint.wrappedRow === undefined :
                copyRows !== undefined || (typeof rows === 'object' && rows.skipWrappedRow === true);
            const resident = renderer?.captureTexture(state.texture, typeof rows === 'object' ? rows.end : rows,
                skipWrappedRow, typeof rows === 'object' ? rows.first : undefined);
            if (resident) residentTextures.set(this, resident);
            else if (footprint?.wrappedRow !== undefined) {
                const pitch = PixelConverter.getSizeInBytes(state.texture.pixelFormat, mipmap.rowStride);
                const image = new Uint8Array(footprint.wrappedRow + pitch);
                image.set(memory.readBytes(mipmap.address, footprint.bytes));
                image.set(memory.readBytes(mipmap.address + footprint.wrappedRow, pitch), footprint.wrappedRow);
                this.textureData = image;
            }
            else this.textureData = memory.readBytes(mipmap.address, footprint?.bytes ??
                (blitRows ? blitRows * mipmap.rowStride * 4 : this.textureBytes(state)));
			if (state.texture.mipmapMaxLevel) {
				this.mipmapData = state.texture.mipmaps.slice(1, state.texture.mipmapMaxLevel + 1).map(level => {
					const size = level.sizeInBytes;
					if (!size || !memory.isValidAddress(level.address) || size > memory.availableAfterAddress(level.address)) return null;
					return memory.readBytes(level.address, size);
				});
			}
			if (state.texture.hasClut) {
                this.clutData = state.texture.clut.snapshot;
			}
		}
	}

    private textureBytes(state: GpuState) {
        const texture = state.texture, mip = texture.mipmap;
        const size = mip.sizeInBytes, available = Memory.EDRAM_SIZE - (mip.address & (Memory.EDRAM_SIZE - 1));
        if (size <= available || !Memory.isVramAddress(mip.address) || (mip.address & Memory.EDRAM_SIZE) ||
            this.primType !== PrimitiveType.Sprites || !batchRenderers.get(this.drawBuffer)?.fastTextureScale ||
            texture.pixelFormat > PixelFormat.PALETTE_T32 || texture.wrapV !== WrapMode.Clamp ||
            texture.mipmapMaxLevel || mip.textureHeight !== mip.sampledHeight) return size;

        // A power-of-two atlas can extend into the next eDRAM mirror. Keep every
        // complete tile before the boundary, even glyphs unused by this batch.
        // Recheck the endpoints every draw so later glyphs can read the tail.
        const pitch = size / mip.sampledHeight;
        if (!pitch || pitch % 16) return size;
        const rows = Math.floor(available / (pitch * 8)) * 8;
        const format = new VertexInfo().setState(state);
        if (!format.transform2D || format.texture !== NumericEnum.Short || format.position !== NumericEnum.Short ||
            format.hasWeight || format.realMorphingVertexCount !== 1) return size;
        const data = this.drawBuffer.getData().subarray(this.dataLow, this.dataHigh);
        const stride = format.size;
        if (!data.byteLength || data.byteLength % (4 * stride)) return size;
        const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
        for (let base = 0; base < data.byteLength; base += 4 * stride) {
            const pos = base + format.positionOffset, uv = base + format.textureOffset;
            const dx = view.getInt16(pos + stride, true) - view.getInt16(pos, true);
            const dy = view.getInt16(pos + stride + 2, true) - view.getInt16(pos + 2, true);
            const v = view.getUint16(uv + stride + 2, true);
            // Only upright, pixel-aligned 1:1 copies. Include filtering and the
            // neighbouring texels used by the upscaler at the lower edge.
            if (dx <= 0 || dy <= 0 || v + 4 > rows || v - view.getUint16(uv + 2, true) !== dy ||
                view.getUint16(uv + stride, true) - view.getUint16(uv, true) !== dx) return size;
        }
        return rows * pitch;
    }

    private sampledSpriteRows(state: GpuState, format: VertexInfo, view: DataView) {
        const texture = state.texture;
        const scale = batchRenderers.get(this.drawBuffer)?.fastTextureScale;
        const mip = texture.mipmap, stride = format.size;
        if (!scale || scale > 4 || mip.sampledHeight !== mip.textureHeight ||
            !view.byteLength || view.byteLength % (4 * stride)) return;
        const repeat = texture.wrapV === WrapMode.Repeat;
        const floating = format.position === NumericEnum.Float;
        const clampedColor = texture.pixelFormat === PixelFormat.RGBA_8888 && texture.wrapV === WrapMode.Clamp;
        if (floating && !clampedColor) return;
        const nearest = !((texture.filterMinification | texture.filterMagnification) & 1);
        const clamped16 = !repeat && texture.pixelFormat <= PixelFormat.RGBA_5551 &&
            texture.filterMinification === 1 && texture.filterMagnification === 1;
        const indexedCopy = texture.pixelFormat === PixelFormat.PALETTE_T32 && nearest;
        const depthClut = texture.pixelFormat === PixelFormat.PALETTE_T16 &&
            (mip.address & (3 * Memory.EDRAM_SIZE)) === 3 * Memory.EDRAM_SIZE;
        const depthColor = nearest && texture.pixelFormat === PixelFormat.RGBA_5650 &&
            (mip.address & (3 * Memory.EDRAM_SIZE)) === 3 * Memory.EDRAM_SIZE;
        const colorClut = texture.pixelFormat === PixelFormat.PALETTE_T16 && !(mip.address & Memory.EDRAM_SIZE);
        if (repeat && ((!indexedCopy && !depthClut && !depthColor && !colorClut && texture.pixelFormat !== PixelFormat.RGBA_8888) ||
            (mip.address & (Memory.EDRAM_SIZE - 1)) + mip.sizeInBytes > Memory.EDRAM_SIZE)) return;
        // The first two vertices of each expanded sprite are the GE
        // endpoints. Positive power-of-two spans give an exact reciprocal.
        // At least one texel per host pixel keeps the last sample half a
        // texel inside the image, including the bilinear filter footprint.
        let last = 0, earliest = mip.sampledHeight;
        for (let base = 0; base < view.byteLength; base += 4 * stride) {
            const pos = base + format.positionOffset, uv = base + format.textureOffset;
            const v = view.getUint16(uv + stride + 2, true), first = view.getUint16(uv + 2, true);
            if (floating) {
                // Match the GE's 12.4 position truncation before checking the
                // slope. A fractional blur offset can collapse a narrow span.
                const x = Math.trunc(view.getFloat32(pos, true) * 16);
                const y = Math.trunc(view.getFloat32(pos + 4, true) * 16);
                const right = Math.trunc(view.getFloat32(pos + stride, true) * 16);
                const bottom = Math.trunc(view.getFloat32(pos + stride + 4, true) * 16);
                if (!(x >= 0 && right <= 512 * 16 && right > x && y >= 0 && bottom <= 512 * 16 &&
                    v > first && v + 2 <= mip.sampledHeight && (v - first) * 16 <= 2 * (bottom - y))) return;
                last = Math.max(last, v + 2);
                continue;
            }
            const x = view.getInt16(pos, true), right = view.getInt16(pos + stride, true);
            const width = right - x, height = view.getInt16(pos + stride + 2, true);
            const top = view.getInt16(pos + 2, true);
            // Upright clamped effects can reduce or shift a view of a 16-bit
            // framebuffer. Keep the bilinear taps beyond the sprite edge.
            if (clamped16 && x >= -512 && right <= 512 && width > 0 && top >= -512 && height <= 512 &&
                height > top && v > first && v - first <= 3 * (height - top)) {
                last = Math.max(last, Math.min(mip.sampledHeight, v + 2));
                continue;
            }
            if (depthColor) {
                // Nearest reduction of an upright depth sprite. Its final
                // pixel center is inside the source edge at every host scale.
                if (x < 0 || right > 512 || width <= 0 || top || first ||
                    height <= 0 || v < height || v > 272) return;
                last = Math.max(last, v);
                continue;
            }
            // Clipping an offset 1:1 copy at a screen edge only removes
            // texels. A nearest lookup needs no taps in the following surface.
            if ((indexedCopy || (colorClut && nearest && !repeat)) && x >= -512 && right <= 1024 && top >= -512 && height <= 1024 &&
                width > 0 && height > top && v <= mip.sampledHeight && v - first === height - top &&
                view.getUint16(uv + stride, true) - view.getUint16(uv, true) === width) {
                // The last tile may extend below the render area. At 1:1
                // every scissored destination row removes one source row.
                const end = indexedCopy ? Math.min(v, first + state.clipPlane.drawBottom + 1 - top) : v;
                if (end <= first) return;
                earliest = Math.min(earliest, first);
                last = Math.max(last, end);
                continue;
            }
            // Other eligible CLUT32 sprites below start at row zero. A
            // mixed batch must include them as well as any interior bands.
            if (indexedCopy) earliest = 0;
            if (x < 0 || right > 1024 || width <= 0 || height <= 0 || v >= mip.sampledHeight) return;
            if (colorClut) {
                // Post-processing can look up each color channel in narrow
                // horizontal bands. Leave two rows for interpolation and filtering.
                if (right > 512 || top < 0 || top >= height || height > 272 || first >= v ||
                    v - first > 2 * (height - top)) return;
                earliest = Math.min(earliest, Math.max(0, first - 2));
                last = Math.max(last, Math.min(mip.sampledHeight, v + 2));
                continue;
            }
            // Screen reductions can flip V and round adjacent tile widths
            // differently. Both endpoints still bound the vertical samples.
            const bottom = Math.max(first, v);
            // A nearest, pixel-aligned copy samples at the texel center.
            // The row immediately below the LCD can belong to another target.
            if (!repeat && nearest && (clampedColor || texture.pixelFormat === PixelFormat.RGBA_5650) &&
                right <= 512 && width > 0 && !top && !first && v === height && height > 0 && height <= 272 &&
                view.getUint16(uv + stride, true) - view.getUint16(uv, true) === width) {
                last = Math.max(last, v);
                continue;
            }
            // Offset tiles of a wrapped 2:1 reduction can only tap the
            // LCD rows and their bilinear margin. captureTexture also
            // keeps the last row for samples crossing the top edge.
            if (repeat && !nearest && texture.pixelFormat === PixelFormat.RGBA_8888 &&
                right <= 512 && top >= 0 && height > top && v <= 272 &&
                v - first === 2 * (height - top) &&
                view.getUint16(uv + stride, true) - view.getUint16(uv, true) === 2 * width) {
                last = Math.max(last, v + 2);
                continue;
            }
            if (texture.pixelFormat === PixelFormat.RGBA_8888 && right <= 512 && !top &&
                (!first || !v) && bottom <= 272 && bottom > height) {
                const inside = bottom >= height * scale && MathUtils.isPowerOfTwo(width) && MathUtils.isPowerOfTwo(height);
                last = Math.max(last, inside ? bottom : Math.min(mip.sampledHeight, bottom + 2));
                continue;
            }
            if (clampedColor) {
                // An upright reduction or upscale may start at different
                // source and destination rows. Include the filter neighbour.
                if (right <= 512 && top >= 0 && height <= 512 && first < v && v - first <= 2 * (height - top) &&
                    (top > 0 || v < height)) {
                    last = Math.max(last, Math.min(mip.sampledHeight, v + 2));
                    continue;
                }
            }
            if (top || first || (!repeat && right > 512)) return;
            // A depth reduction starts at V=0. Keep both lower filter taps
            // here and the wrapped top neighbour in the resident texture.
            if (repeat && depthClut && v >= height && MathUtils.isPowerOfTwo(height) && MathUtils.isPowerOfTwo(width)) {
                last = Math.max(last, Math.min(mip.sampledHeight, v + 2));
                continue;
            }
            // Side-by-side display pages may start past X=480. For repeat
            // only trim exact copies. The top filter tap is captured separately.
            if (repeat && (v !== height || height > 272 ||
                view.getUint16(uv + stride, true) - view.getUint16(uv, true) !== width)) return;
            if (v >= height * scale && MathUtils.isPowerOfTwo(width) && MathUtils.isPowerOfTwo(height)) {
                last = Math.max(last, v);
            } else if (v === height && height <= 272) {
                // A 1:1 vertical copy can sample just beyond the bottom
                // edge at higher host scales. Include the quad filter margin.
                last = Math.max(last, repeat && nearest ? v : Math.min(mip.sampledHeight, v + 2));
            } else return;
        }
        if (depthColor) return {first: 0, end: last, skipWrappedRow: true};
        if (colorClut || indexedCopy) return {first: earliest, end: last, skipWrappedRow: false};
        return last;
    }

    private sampledProjectedSpriteRows(state: GpuState, format: VertexInfo) {
        const {texture, viewport, projectionMatrix: p} = state;
        const mip = texture.mipmap, stride = format.size;
        const scale = batchRenderers.get(this.drawBuffer)?.fastTextureScale;
        if (!scale || this.dataHigh - this.dataLow !== 2 * stride ||
            format.position !== NumericEnum.Float || format.texture !== NumericEnum.Float ||
            format.hasWeight || format.realMorphingVertexCount !== 1 || mip.textureHeight !== mip.sampledHeight ||
            texture.textureMapMode !== TextureMapMode.GU_TEXTURE_COORDS || texture.scaleV !== 1 || texture.offsetV !== 0 ||
            !hasIdentityWorldView(state) || p[1] !== 0 || p[3] !== 0 || p[4] !== 0 || p[7] !== 0 ||
            p[8] !== 0 || p[9] !== 0 || p[11] !== 0 || p[15] !== 1) return;

        // A single upright orthographic rectangle has V varying only along Y.
        // Use the same snapped edges as ProjectedSpriteBuffer. Snapping a small
        // downsample pass outwards can extend V by several source texels.
        const data = this.drawBuffer.getData().subarray(this.dataLow, this.dataHigh);
        const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
        const x = format.positionOffset, y = x + 4, vOffset = format.textureOffset + 4;
        const project = (offset: number, scale: number, bias: number) =>
            Math.fround(view.getFloat32(offset, true) * scale + bias);
        const top = project(y, p[5], p[13]), bottom = project(y + stride, p[5], p[13]);
        const dx = (project(x + stride, p[0], p[12]) - project(x, p[0], p[12])) * viewport.width;
        const last = view.getFloat32(vOffset + stride, true);
        if (!(dx > 0 && (bottom - top) * viewport.height > 0 && last > 0 && last <= 1) ||
            view.getFloat32(vOffset, true) !== 0) return;
        const span = new Float32Array(4);
        alignSpriteSpan(span, top, bottom, viewport.height, viewport.y, state.offset.y, 7);
        const v = last * mip.textureHeight, end = v * span[3];
        // projectedCorner rounds both edges to guest pixels. When the aligned
        // span stays inside the source and advances at least 1.25 texels per
        // host pixel, the final center is at least 0.625 texels inside. The
        // linear filter therefore cannot touch the adjacent framebuffer.
        const center = viewport.y - state.offset.y;
        const height = Math.round(span[1] * viewport.height + center) - Math.round(span[0] * viewport.height + center);
        if (height > 0 && end > 0 && end <= v && end - v * span[2] >= 1.25 * height * scale) return Math.ceil(v);
        if (end > 0 && end + 2 < mip.sampledHeight) return Math.ceil(end) + 2;
    }

    // A clamped post-process can use a small part of a power-of-two VRAM
    // texture. Reading its unused tail can download another render target,
    // even when the requested pixels themselves are already in memory.
    private nearestBlitRows(state: GpuState, scale: number) {
        const sprites = this.primType === PrimitiveType.Sprites;
        if (!sprites && (this.primType !== PrimitiveType.Triangles || this.indexCount <= 6)) return;
        const {texture, vertex} = state, mip = texture.mipmap;
        if (!vertex.transform2D || scale > 4 || !Memory.isVramAddress(mip.address) ||
            texture.swizzled || texture.mipmapMaxLevel || texture.filterMinification || texture.filterMagnification ||
            texture.wrapV !== WrapMode.Clamp || mip.textureHeight !== mip.sampledHeight || mip.textureWidth !== mip.rowStride ||
            (texture.pixelFormat !== PixelFormat.RGBA_8888 && (sprites || texture.pixelFormat !== PixelFormat.PALETTE_T32))) return;
        const format = new VertexInfo().setState(state);
        if (format.position !== NumericEnum.Short || format.texture !== NumericEnum.Short ||
            format.hasIndex || format.hasWeight || format.realMorphingVertexCount !== 1) return;
        const stride = format.size, step = sprites ? stride * 4 : stride;
        const data = this.drawBuffer.getData(), length = this.dataHigh - this.dataLow;
        if (!length || length % step) return;
        const view = new DataView(data.buffer, data.byteOffset + this.dataLow, length);
        let last = 0;
        for (let base = 0; base < length; base += step) {
            const uv = base + format.textureOffset, pos = base + format.positionOffset;
            const u = view.getUint16(uv, true), v = view.getUint16(uv + 2, true);
            const x = view.getInt16(pos, true), y = view.getInt16(pos + 2, true);
            if (!sprites) {
                // For every triangle V equals screen Y, including tiles
                // clipped by the inclusive region or scissor boundary.
                if (u !== x || v !== y || u > mip.sampledWidth || v > mip.sampledHeight) return;
                last = Math.max(last, v);
            } else {
                // Each expanded sprite starts with its two GE endpoints.
                // Offset blurs translate these independently, sometimes offscreen.
                const right = view.getUint16(uv + stride, true), bottom = view.getUint16(uv + stride + 2, true);
                if (u >= right || v >= bottom || right > mip.sampledWidth || bottom > mip.sampledHeight ||
                    x < -512 || y < -512 || x > 512 || y > 512 ||
                    right - u !== view.getInt16(pos + stride, true) - x ||
                    bottom - v !== view.getInt16(pos + stride + 2, true) - y) return;
                last = Math.max(last, bottom);
            }
        }
        if (!sprites) last = Math.min(last, state.clipPlane.drawBottom + 1);
        if (last > 0 && last < mip.sampledHeight) return last;
    }

    // Through-mode copies carry texel coordinates. For upright, pixel-aligned
    // 1:1 columns the nearest sample at each pixel center is inside [0, height).
    // Repeat mode therefore needs neither the wrapped row nor a filter margin.
    private nearestStripRows(state: GpuState, scale: number) {
        const {texture, vertex} = state, mip = texture.mipmap;
        if (!vertex.transform2D || scale > 4 || !Memory.isVramAddress(mip.address) ||
            texture.pixelFormat !== PixelFormat.RGBA_8888 || texture.mipmapMaxLevel || texture.swizzled ||
            texture.wrapV !== WrapMode.Repeat || texture.filterMinification || texture.filterMagnification ||
            mip.sampledHeight <= 272 || mip.sampledHeight !== mip.textureHeight ||
            this.indexCount < 4 || this.indexCount > 128 || (this.indexCount & 1)) return;
        const format = new VertexInfo().setState(state);
        if (format.position !== NumericEnum.Short || format.texture !== NumericEnum.Short ||
            format.hasIndex || format.hasWeight || format.realMorphingVertexCount !== 1) return;
        const data = this.drawBuffer.getData();
        const view = new DataView(data.buffer, data.byteOffset + this.dataLow, this.dataHigh - this.dataLow);
        let lastX = -1, height = 0;
        for (let i = this.indexLow; i < this.indexHigh; i += 2) {
            const a = this.drawBuffer.indices[i] * format.size, b = this.drawBuffer.indices[i + 1] * format.size;
            if (Math.max(a, b) + format.size > view.byteLength) return;
            const x = format.positionOffset, y = x + 2, u = format.textureOffset, v = u + 2;
            const column = view.getInt16(a + x, true), bottom = view.getInt16(b + y, true);
            if (column <= lastX || column > mip.sampledWidth || view.getInt16(b + x, true) !== column ||
                view.getUint16(a + u, true) !== column || view.getUint16(b + u, true) !== column ||
                view.getInt16(a + y, true) !== 0 || view.getUint16(a + v, true) !== 0 ||
                bottom <= 0 || bottom > 272 || (height && height !== bottom) || view.getUint16(b + v, true) !== bottom) return;
            height = bottom;
            lastX = column;
        }
        return height;
    }

    // Through-mode reductions can declare a power-of-two texture height
    // greater than the packed image. Bilinear repeat still needs the last
    // declared row for samples near V=0.
    private sampledThroughStripRows(state: GpuState, scale: number) {
        const {texture, vertex} = state, mip = texture.mipmap;
        if (!vertex.transform2D || scale > 4 || !Memory.isVramAddress(mip.address) ||
            texture.pixelFormat !== PixelFormat.RGBA_8888 || texture.mipmapMaxLevel || texture.swizzled ||
            texture.wrapU !== WrapMode.Clamp || !(texture.filterMinification & 1) || !(texture.filterMagnification & 1) ||
            mip.rowStride >= mip.textureWidth || mip.sampledHeight !== mip.textureHeight ||
            this.indexCount < 4 || this.indexCount > 128) return;
        const format = new VertexInfo().setState(state);
        if (format.position !== NumericEnum.Short || format.texture !== NumericEnum.Short ||
            format.hasIndex || format.hasWeight || format.realMorphingVertexCount !== 1) return;
        const data = this.drawBuffer.getData();
        const view = new DataView(data.buffer, data.byteOffset + this.dataLow, this.dataHigh - this.dataLow);
        const indices = this.drawBuffer.indices;
        const points = [{x: 0, y: 0, v: 0}, {x: 0, y: 0, v: 0}, {x: 0, y: 0, v: 0}];
        const setup = new GeTriangleSetup();
        let rows = 0;
        for (let i = this.indexLow + 2; i < this.indexHigh; i++) {
            for (let corner = 0; corner < 3; corner++) {
                const base = indices[i - 2 + corner] * format.size;
                if (base + format.size > view.byteLength) return;
                const point = points[corner], position = base + format.positionOffset;
                point.x = view.getInt16(position, true);
                point.y = view.getInt16(position + 2, true);
                point.v = view.getUint16(base + format.textureOffset + 2, true);
            }
            if (!setup.set(points)) continue;
            const [a, b, c] = points;
            const bottom = Math.max(a.y, b.y, c.y), last = Math.max(a.v, b.v, c.v);
            if (Math.min(a.y, b.y, c.y) !== 0 || bottom > 272 || last === 0 || last > 2 * bottom ||
                points.some(({x, y, v}) => x < 0 || x > 512 || (y === 0 ? v !== 0 : y !== bottom || v !== last))) return;
            // The plane is horizontal in X. Check its GE rounding at the
            // extremes, with a subpixel of margin around the rasterized edges.
            const plane = setup.texturePlane(a.v, b.v, c.v);
            if (!plane || plane.dx !== 0 || plane.dy < 0) return;
            const top = ((plane.base - plane.dy) >> 14) * plane.scale;
            const end = ((plane.base + plane.dy * (bottom * 16 + 1)) >> 14) * plane.scale;
            if ((texture.wrapV === WrapMode.Repeat && top < -0.25) || end >= last + 1) return;
            rows = Math.max(rows, last + 2);
        }
        if (rows > 0 && rows < mip.sampledHeight) return rows;
    }

    // A post-processing strip can cover the viewport with pairs of top and
    // bottom vertices. With W = 1 and horizontal edges, V varies only with Y.
    // Short UVs in 3D are unsigned fractions, unlike through-mode texels.
    private sampledProjectedStripRows(state: GpuState, format: VertexInfo) {
        const {texture, viewport, worldMatrix: world} = state;
        const mip = texture.mipmap;
        if (!this.drawBuffer.renderer?.fastTextureScale || this.indexCount < 4 || this.indexCount > 128 || (this.indexCount & 1) ||
            format.position !== NumericEnum.Short || format.texture !== NumericEnum.Short || format.hasIndex ||
            format.hasWeight || format.realMorphingVertexCount !== 1 || mip.textureHeight !== mip.sampledHeight ||
            texture.pixelFormat !== PixelFormat.RGBA_8888 || texture.wrapV !== WrapMode.Clamp ||
            texture.textureMapMode !== TextureMapMode.GU_TEXTURE_COORDS || texture.offsetV !== 0 ||
            !identityTransform.every((v, i) => state.viewMatrix[i] === v) ||
            !identityProjection.every((v, i) => state.projectionMatrix[i] === v) ||
            world[1] !== 0 || world[3] !== 0 || world[6] !== 0 || world[7] !== 0 || world[10] !== 1 ||
            !(viewport.height < 0) || !Number.isInteger(viewport.height) || !Number.isInteger(viewport.y - state.offset.y)) return;

        const data = this.drawBuffer.getData();
        const view = new DataView(data.buffer, data.byteOffset + this.dataLow, this.dataHigh - this.dataLow);
        let lastX = -Infinity, lastV = 0;
        for (let i = this.indexLow; i < this.indexHigh; i += 2) {
            const a = this.drawBuffer.indices[i] * format.size, b = this.drawBuffer.indices[i + 1] * format.size;
            if (Math.max(a, b) + format.size > view.byteLength) return;
            const x = format.positionOffset, y = x + 2, v = format.textureOffset + 2;
            const column = view.getInt16(a + x, true);
            const bottomV = view.getUint16(b + v, true);
            if (column <= lastX || column !== view.getInt16(b + x, true) ||
                view.getInt16(a + y, true) !== 0 || view.getInt16(b + y, true) / 32768 * world[4] !== -2 ||
                view.getUint16(a + v, true) !== 0 || !bottomV || (lastV && lastV !== bottomV)) return;
            lastX = column;
            lastV = bottomV;
        }
        const end = lastV / 32768 * texture.scaleV * mip.textureHeight;
        if (end > 0 && end <= 272) return Math.ceil(end) + 2;
    }

    // Floating-point post-processing draws often reference a complete 512-row
    // display page while sampling just a few rows. Through V is in texels
    // even when TSIZE exceeds the GE's 512 addressable rows. Keep a filter
    // margin and let the framebuffer supply the last row for repeat mode.
    private sampledFloatRows(texture: TextureState, format: VertexInfo) {
        const mip = texture.mipmap;
        const sprites = this.primType === PrimitiveType.Sprites;
        const indexedCopy = sprites && texture.pixelFormat === PixelFormat.PALETTE_T8 &&
            !texture.filterMinification && !texture.filterMagnification && mip.textureHeight === mip.sampledHeight;
        const color = texture.pixelFormat === PixelFormat.RGBA_8888 && mip.rowStride <= 512;
        if (!this.drawBuffer.renderer?.fastTextureScale || (!color && !indexedCopy) || this.indexCount > 128 ||
            format.hasWeight || format.realMorphingVertexCount !== 1) return;
        const data = this.drawBuffer.getData().subarray(this.dataLow, this.dataHigh);
        const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
        let last = 0, bottom = 0, top = false;
        for (const index of this.drawBuffer.indices.subarray(this.indexLow, this.indexHigh)) {
            const base = index * format.size;
            if (base + format.size > data.byteLength) return;
            const y = view.getFloat32(base + format.positionOffset + 4, true);
            const v = view.getFloat32(base + format.textureOffset + 4, true);
            if (!Number.isInteger(y) || y < 0 || y > 272 || !(v >= 0 && v <= 272)) return;
            if (indexedCopy && v !== y) return;
            if (sprites) {
                last = Math.max(last, v);
            } else if (y === 0 && v === 0) {
                top = true;
            } else {
                if (!v || !y || v > 8 * y || (bottom && (bottom !== y || last !== v))) return;
                bottom = y;
                last = v;
            }
        }
        // Nearest 1:1 vertical copies sample strictly inside their integer
        // edges. Byte indices often span the visible rows of a 16-bit page.
        if (indexedCopy) return last || undefined;
        if (last && (sprites || top)) return Math.ceil(last) + 2;
    }

    private sampledTextureRows(state: GpuState) {
        const texture = state.texture;
        const mip = texture.mipmap;
        const sprites = this.primType === PrimitiveType.Sprites;
        const triangles = this.primType === PrimitiveType.Triangles;
        const pair = triangles && this.indexCount === 6;
        const point = this.primType === PrimitiveType.Points && this.indexCount === 1;
        const clamped16 = sprites && texture.pixelFormat <= PixelFormat.RGBA_5551 && texture.wrapV === WrapMode.Clamp &&
            texture.filterMinification === 1 && texture.filterMagnification === 1;
        if ((!sprites && !triangles && !point && this.primType !== PrimitiveType.TriangleStrip) || !Memory.isVramAddress(mip.address) ||
            mip.sampledHeight <= (clamped16 ? 128 : 272) || texture.mipmapMaxLevel) return;
        if ((triangles || point) && !this.drawBuffer.renderer?.fastTextureScale) return;
        const format = new VertexInfo().setState(state);
        if (point) {
            // A through point has one constant UV, even when replicated at
            // higher resolution. Leave edge and wrapping taps to the full view.
            if (!format.transform2D || format.hasIndex || format.hasWeight || format.realMorphingVertexCount !== 1 ||
                format.texture !== NumericEnum.Short || this.dataHigh - this.dataLow !== format.size ||
                mip.textureHeight !== mip.sampledHeight || texture.pixelFormat !== PixelFormat.RGBA_8888) return;
            const data = this.drawBuffer.getData();
            const v = new DataView(data.buffer, data.byteOffset + this.dataLow, format.size).getUint16(format.textureOffset + 2, true);
            return (v >= 2 || texture.wrapV === WrapMode.Clamp) && v + 2 < mip.sampledHeight ? v + 2 : undefined;
        }
        if (format.transform2D && format.position === NumericEnum.Float && format.texture === NumericEnum.Float) {
            // Tiled reductions can use a triangle list with top and bottom
            // vertices matching the same texture rows across every tile.
            return this.sampledFloatRows(texture, format);
        }
        if (triangles && !pair) return;
        if (!format.transform2D && this.primType === PrimitiveType.TriangleStrip) {
            return this.sampledProjectedStripRows(state, format);
        }
        const quad = pair || (!sprites && this.indexCount === 4);
        // Larger strips use the driver's affine interpolation path.
        if (!quad && !sprites && texture.wrapV !== WrapMode.Clamp) return;
        if (!quad && !sprites && this.indexCount - 2 <= maxTexturePlaneTriangles) return;
        if (sprites && !format.transform2D) {
            if (texture.wrapV === WrapMode.Clamp) return this.sampledProjectedSpriteRows(state, format);
            return;
        }
        const floatPosition = (pair || sprites) && format.position === NumericEnum.Float;
        if (!format.transform2D || (!floatPosition && format.position !== NumericEnum.Short) || format.texture !== NumericEnum.Short ||
            format.hasWeight || format.realMorphingVertexCount !== 1) return;
        const data = this.drawBuffer.getData().subarray(this.dataLow, this.dataHigh);
        const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
        if (sprites) return this.sampledSpriteRows(state, format, view);
        const indices = this.drawBuffer.indices.subarray(this.indexLow, this.indexHigh);
        if (quad) {
            // For a top-aligned quad V depends only on Y. Reserve a margin for
            // fixed-point interpolation and filtering. Repeat at V=0 also needs
            // the very last texture row, handled separately by captureTexture.
            if (mip.sampledHeight !== mip.textureHeight || mip.rowStride > 512) return;
            const clampedColor = texture.pixelFormat === PixelFormat.RGBA_8888 && texture.wrapV === WrapMode.Clamp;
            // Strips put the top edge first. A triangle list can repeat
            // either corner along the diagonal. An inset clamped source
            // can start at a nonzero row with the same slope bound.
            let bottom = 0, lastV = 0, firstV: number | undefined;
            for (let i = 0; i < indices.length; i++) {
                const base = indices[i] * format.size;
                if (base + format.size > data.byteLength) return;
                const pos = base + format.positionOffset;
                const y = floatPosition ? view.getFloat32(pos + 4, true) : view.getInt16(pos + 2, true);
                const v = view.getUint16(base + format.textureOffset + 2, true);
                const top = y === 0 && (v === 0 || clampedColor);
                if (!pair && top !== (i < 2)) return;
                if (top) {
                    if (firstV !== undefined && firstV !== v) return;
                    firstV = v;
                    continue;
                }
                if (!Number.isInteger(y) || y > 272 || !v || v > y || (bottom && (bottom !== y || lastV !== v))) return;
                bottom = y;
                lastV = v;
            }
            return firstV !== undefined && lastV > firstV ? Math.min(mip.sampledHeight, lastV + 2) : undefined;
        }
        let last = 0, margin = 0;
        let ax = 0, ay = 0, av = 0, bx = 0, by = 0, bv = 0, count = 0;
        for (const index of indices) {
            const base = index * format.size;
            if (base + format.size > data.byteLength) return;
            const position = base + format.positionOffset;
            const x = view.getInt16(position, true), y = view.getInt16(position + 2, true);
            const v = view.getUint16(base + format.textureOffset + 2, true);
            if (x < 0 || x > 512 || y < 0 || y > 272 || v >= mip.sampledHeight) return;
            const dx = x - ax, dy = y - ay, dv = v - av;
            const edgeX = bx - ax, edgeY = by - ay, edgeV = bv - av;
            const area = Math.abs(edgeX * dy - edgeY * dx);
            if (count++ >= 2 && area) {
                const slopeX = Math.abs(edgeV * dy - edgeY * dv) / area;
                const slopeY = Math.abs(edgeX * dv - edgeV * dx) / area;
                margin = Math.max(margin, slopeX + slopeY);
            }
            last = Math.max(last, v);
            ax = bx;
            ay = by;
            av = bv;
            bx = x;
            by = y;
            bv = v;
        }
        // The plane is affine over each triangle. Include a pixel around the
        // vertices for raster bias and enough texels for bilinear filtering.
        return Math.min(mip.sampledHeight, Math.ceil(last + margin) + 2);
    }

	materializeTexture() {
		const source = getResidentTexture(this);
		if (!source) return;
		this.textureData = source.read();
		releaseResidentTexture(this);
	}

    snapshotUploadedTexture(range: ReturnType<Memory['physicalViewRange']>, copies: Map<number, Uint8Array>) {
        const snapshot = (view: Uint8Array | null) => {
            if (!view || view.buffer !== range.buffer || view.byteOffset >= range.end ||
                view.byteOffset + view.byteLength <= range.start) return view;
            const previous = copies.get(view.byteOffset);
            if (previous?.byteLength === view.byteLength) return previous;
            const pixels = view.slice();
            copies.set(view.byteOffset, pixels);
            return pixels;
        };
        this.textureData = snapshot(this.textureData);
        if (this.mipmapData) {
            for (let level = 0; level < this.mipmapData.length; level++) {
                this.mipmapData[level] = snapshot(this.mipmapData[level]);
            }
        }
    }
	
	//getData() { return this.drawBuffer.data.subarray(this.dataLow, this.dataHigh); }
	//getIndices() { return this.drawBuffer.indices.subarray(this.indexLow, this.indexHigh); }
	
	//get indexCount() { return this.indexHigh - this.indexLow; }
}
