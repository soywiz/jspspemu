import {addViewportCenter, geMatrixDot, gePositionTransform, geReciprocal, truncateFloat24, truncateProductFloat24} from './gpu_math';
import {CullingDirection, GpuState, NumericEnum, PrimitiveType, ShadingModelEnum, VertexInfo, ViewPort} from './gpu_state';
import {writeTriangleIndices} from './gpu_vertex';
import {GpuOpCodes as Op} from './gpu_opcodes';
import {ArrayBufferUtils} from '../../global/utils';

const guardBandLimit = 4095 + 15.5 / 16;
const outOfRange = 64;
const visitedInside = 128;

const clipRegisters = [Op.CLIPENABLE, Op.VIEWPORTX1, Op.VIEWPORTY1, Op.VIEWPORTZ1, Op.VIEWPORTX2, Op.VIEWPORTY2, Op.VIEWPORTZ2];
const verticesPerBox = 32;
const maxRetainedClipIndices = 16 * 1024;
const rejectedTriangles = {indices: new Uint32Array(0), primitive: PrimitiveType.Triangles, crossesNear: false};
let clipIndexScratch = new Uint32Array(512);

interface ClipCacheEntry {
    vertexType: number;
    transform: Float32Array;
    registers: number[];
    primitive: PrimitiveType;
    trackNear: boolean;
    input: Uint8Array;
    inputWords?: Uint32Array;
    copiedInput: boolean;
    indices: Uint32Array<ArrayBuffer>;
    bounds?: Float32Array;
    meshBounds?: Float32Array;
    result: ReturnType<typeof clipPrimitives>;
}

function equalWords(a: Uint32Array, b: Uint32Array) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
}

function equalClipInput(input: Uint8Array, cached: ClipCacheEntry, transferWords?: Uint32Array) {
    if (input.length !== cached.input.length) return false;
    if (!transferWords || !cached.copiedInput || input.buffer !== transferWords.buffer) {
        return ArrayBufferUtils.equalBytes(input, cached.input);
    }
    const offset = input.byteOffset - transferWords.byteOffset;
    const wordBytes = input.length & ~3;
    if (offset < 0 || (offset & 3) || offset + wordBytes > transferWords.byteLength) {
        return ArrayBufferUtils.equalBytes(input, cached.input);
    }
    const words = cached.inputWords;
    if (!words) {
        // Only retain a word view once the same independent snapshot has been seen twice.
        if (!ArrayBufferUtils.equalBytes(input, cached.input)) return false;
        cached.inputWords = new Uint32Array(cached.input.buffer, cached.input.byteOffset, wordBytes >>> 2);
        return true;
    }
    const first = offset >>> 2;
    for (let i = 0; i < words.length; i++) if (transferWords[first + i] !== words[i]) return false;
    for (let i = wordBytes; i < input.length; i++) if (input[i] !== cached.input[i]) return false;
    return true;
}

function enclosingBounds(bounds: Float32Array) {
    if (bounds.length === 6) return bounds;
    const mesh = bounds.slice(0, 6);
    for (let box = 6; box < bounds.length; box += 6) {
        for (let axis = 0; axis < 3; axis++) {
            mesh[axis] = Math.min(mesh[axis], bounds[box + axis]);
            mesh[axis + 3] = Math.max(mesh[axis + 3], bounds[box + axis + 3]);
        }
    }
    return mesh;
}

function indicesFitMesh(indices: Uint32Array, vertexCount: number) {
    for (let i = 0; i < indices.length; i++) if (indices[i] >= vertexCount) return false;
    return true;
}

export class GeClipCache {
    private readonly histories = new Map<number, (ClipCacheEntry | undefined)[]>();
    private entries: (ClipCacheEntry | undefined)[] = [];
    private copyInput = false;
    private transferWords?: Uint32Array;

    begin(count: number, copyInput = false, vertices?: Uint8Array) {
        this.copyInput = copyInput;
        // Share one word view across the draws borrowing this GE transfer.
        this.transferWords = copyInput && vertices && !(vertices.byteOffset & 3) ?
            new Uint32Array(vertices.buffer, vertices.byteOffset, vertices.byteLength >>> 2) : undefined;
        // A scene, its effects, and the HUD can arrive in separate transfers.
        // Allow small changes in batch count and bound the retained transfers.
        // Every hit still checks the full source data and clipping state.
        const key = count < 16 ? 0 : Math.ceil(count / 32);
        const history = this.histories.get(key) ?? [];
        this.histories.delete(key);
        if (this.histories.size >= 5) this.histories.delete(this.histories.keys().next().value!);
        this.histories.set(key, history);
        history.length = count;
        this.entries = history;
    }

    clear() {
        this.histories.clear();
        this.entries = [];
        this.transferWords = undefined;
    }
    forget(slot: number) { this.entries[slot] = undefined; }

    clip(slot: number, state: GpuState, matrix: Float32Array, vertex: VertexInfo, input: Uint8Array,
         primitive: PrimitiveType, indices: Uint32Array<ArrayBuffer>, trackNear: boolean) {
        const previous = this.entries[slot];
        const entry = previous?.vertexType === vertex.value && equalClipInput(input, previous, this.transferWords) ? previous : undefined;
        if (entry && (!this.copyInput || entry.copiedInput) && entry.primitive === primitive && entry.trackNear === trackNear &&
            matrix.every((value, i) => Object.is(value, entry.transform[i])) &&
            clipRegisters.every((op, i) => state.data[op] === entry.registers[i]) &&
            equalWords(indices, entry.indices)) {
            if (this.copyInput) return entry.result;
            // Hold the current frame's views even on a hit, so old draw buffers can be collected.
            if (entry.result?.indices === entry.indices) entry.result = {...entry.result, indices};
            entry.input = input;
            entry.inputWords = undefined;
            entry.copiedInput = false;
            entry.indices = indices;
            return entry.result;
        }
        const bounds = entry ? entry.bounds ?? vertexBounds(vertex, input) : undefined;
        if (this.copyInput && entry?.copiedInput && bounds?.length && !trackNear &&
            !vertex.transform2D && !vertex.hasWeight && vertex.hasPosition &&
            primitive >= PrimitiveType.Triangles && primitive <= PrimitiveType.TriangleFan && indices.length > 16) {
            entry.bounds = bounds;
            const meshBounds = entry.meshBounds ??= enclosingBounds(bounds);
            // The previous exact result remains reusable with its own transform and indices.
            if (patchOutsideClipVolume(matrix, meshBounds) &&
                indicesFitMesh(indices, Math.floor(input.length / vertex.size))) return rejectedTriangles;
        }
        const result = clipPrimitives(state, matrix, vertex, input, primitive, indices, trackNear, bounds);
        // The GE worker can overwrite submitted geometry. Reuse independent
        // vertex and index snapshots only while their contents still match.
        const persistentInput = this.copyInput ? (entry?.copiedInput ? entry.input : input.slice()) : input;
        let persistentIndices = indices;
        if (this.copyInput) {
            persistentIndices = previous?.copiedInput && equalWords(indices, previous.indices) ? previous.indices : indices.slice();
        }
        const transform = previous?.transform.length === matrix.length ? previous.transform : new Float32Array(matrix.length);
        transform.set(matrix);
        const registers = previous?.registers ?? new Array<number>(clipRegisters.length);
        for (let i = 0; i < clipRegisters.length; i++) registers[i] = state.data[clipRegisters[i]];
        const cachedResult = result?.indices === indices && this.copyInput ? {...result, indices: persistentIndices} : result;
        if (previous) {
            previous.transform = transform;
            previous.vertexType = vertex.value;
            previous.primitive = primitive;
            previous.trackNear = trackNear;
            if (previous.input !== persistentInput) {
                previous.inputWords = undefined;
                previous.meshBounds = undefined;
            }
            previous.input = persistentInput;
            previous.copiedInput = this.copyInput;
            previous.indices = persistentIndices;
            previous.bounds = bounds;
            previous.result = cachedResult;
        } else {
            this.entries[slot] = {vertexType: vertex.value, transform, registers, primitive, trackNear,
                input: persistentInput, copiedInput: this.copyInput, indices: persistentIndices, bounds, result: cachedResult};
        }
        return result;
    }
}

function clipPositionReader(vertex: VertexInfo, input: Uint8Array) {
    const view = new DataView(input.buffer, input.byteOffset, input.byteLength);
    // Signed 8- and 16-bit positions remain exact after normalization to GE float24.
    switch (vertex.position) {
        case NumericEnum.Byte: return (offset: number) => view.getInt8(offset) / 128;
        case NumericEnum.Short: return (offset: number) => view.getInt16(offset, true) / 32768;
        default: return (offset: number) => truncateFloat24(view.getFloat32(offset, true));
    }
}

export function vertexBounds(vertex: VertexInfo, input: Uint8Array, boxSize = verticesPerBox) {
    const count = Math.floor(input.length / vertex.size);
    const bounds = new Float32Array(Math.ceil(count / boxSize) * 6);
    const position = clipPositionReader(vertex, input);
    for (let first = 0, box = 0; first < count; first += boxSize, box += 6) {
        let minX = Infinity, minY = Infinity, minZ = Infinity;
        let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
        const end = Math.min(first + boxSize, count);
        for (let index = first; index < end; index++) {
            const start = index * vertex.size + vertex.positionOffset;
            const x = position(start), y = position(start + vertex.positionSize), z = position(start + 2 * vertex.positionSize);
            minX = Math.min(minX, x); minY = Math.min(minY, y); minZ = Math.min(minZ, z);
            maxX = Math.max(maxX, x); maxY = Math.max(maxY, y); maxZ = Math.max(maxZ, z);
        }
        bounds[box] = minX; bounds[box + 1] = minY; bounds[box + 2] = minZ;
        bounds[box + 3] = maxX; bounds[box + 4] = maxY; bounds[box + 5] = maxZ;
    }
    return bounds;
}

function maxLinearRowSum(matrix: Float32Array) {
    let magnitude = 0;
    for (let row = 0; row < 4; row++) {
        const terms = Math.abs(matrix[row]) + Math.abs(matrix[row + 4]) + Math.abs(matrix[row + 8]);
        magnitude = Math.max(magnitude, terms);
    }
    return magnitude;
}

function maxTranslation(matrix: Float32Array) {
    return Math.max(Math.abs(matrix[12]), Math.abs(matrix[13]), Math.abs(matrix[14]), Math.abs(matrix[15]));
}

function clipMargin(position: number, linear: number, translation: number) {
    // The fourth input is always 1. Bound the absolute terms of each row
    // before cancellation, without multiplying the translation by XYZ.
    const magnitude = position * linear + translation;
    return magnitude >= 2 ** -110 && magnitude < 2 ** 127 ? magnitude / 4096 : Infinity;
}

export const enum ClipVolume { Outside = -1, Intersecting = 0, Inside = 1 }

function viewportInsideGuardBand(viewport: ViewPort, depthClamp: boolean) {
    const {x, y, width, height} = viewport;
    return x > Math.abs(width) + 1 && x + Math.abs(width) < guardBandLimit - 1 &&
        y > Math.abs(height) + 1 && y + Math.abs(height) < guardBandLimit - 1 &&
        (depthClamp || (viewport.z >= Math.abs(viewport.depth) && viewport.z + Math.abs(viewport.depth) <= 65535));
}

export function classifyPatchBounds(state: GpuState, matrix: Float32Array, bounds: Float32Array) {
    return classifyClipBounds(matrix, bounds, viewportInsideGuardBand(state.viewport, state.clipPlane.enabled));
}

export function patchOutsideClipVolume(matrix: Float32Array, bounds: Float32Array) {
    return classifyClipBounds(matrix, bounds, false) === ClipVolume.Outside;
}

function classifyClipBounds(matrix: Float32Array, bounds: Float32Array, inside: boolean) {
    const minX = bounds[0], minY = bounds[1], minZ = bounds[2];
    const maxX = bounds[3], maxY = bounds[4], maxZ = bounds[5];
    const margin = clipMargin(Math.max(1, -minX, maxX, -minY, maxY, -minZ, maxZ), maxLinearRowSum(matrix), maxTranslation(matrix));
    // Even the corner furthest inside a plane must be strictly outside it.
    // Different vertices outside different planes can still form a visible triangle.
    for (let axis = 0; axis < 3; axis++) {
        for (let sign = -1; sign <= 1; sign += 2) {
            const a = matrix[3] + sign * matrix[axis];
            const b = matrix[7] + sign * matrix[axis + 4];
            const c = matrix[11] + sign * matrix[axis + 8];
            const d = matrix[15] + sign * matrix[axis + 12];
            const maximum = a * (a < 0 ? minX : maxX) + b * (b < 0 ? minY : maxY) + c * (c < 0 ? minZ : maxZ) + d;
            if (maximum < -margin) return ClipVolume.Outside;
            if (inside) {
                // Every corner must be strictly inside every plane to skip clipping.
                const minimum = a * (a < 0 ? maxX : minX) + b * (b < 0 ? maxY : minY) + c * (c < 0 ? maxZ : minZ) + d;
                inside = minimum > margin;
            }
        }
    }
    return inside ? ClipVolume.Inside : ClipVolume.Intersecting;
}

function boxInside(matrix: Float32Array, bounds: Float32Array, box: number, linear: number, translation: number) {
    const minX = bounds[box], minY = bounds[box + 1], minZ = bounds[box + 2];
    const maxX = bounds[box + 3], maxY = bounds[box + 4], maxZ = bounds[box + 5];
    const margin = clipMargin(Math.max(1, -minX, maxX, -minY, maxY, -minZ, maxZ), linear, translation);
    // Clip space accepts points where w ± x, w ± y and w ± z are all positive.
    // Each plane reaches its minimum at the corner selected by the signs of its coefficients.
    for (let axis = 0; axis < 3; axis++) {
        for (let sign = -1; sign <= 1; sign += 2) {
            const a = matrix[3] + sign * matrix[axis];
            const b = matrix[7] + sign * matrix[axis + 4];
            const c = matrix[11] + sign * matrix[axis + 8];
            const d = matrix[15] + sign * matrix[axis + 12];
            const minimum = a * (a < 0 ? maxX : minX) + b * (b < 0 ? maxY : minY) + c * (c < 0 ? maxZ : minZ) + d;
            if (!(minimum > margin)) return false;
        }
    }
    return true;
}

export function clipPrimitives(state: GpuState, matrix: Float32Array, vertex: VertexInfo, input: Uint8Array,
                               primitive: PrimitiveType, indices: Uint32Array, trackNear = false, bounds?: Float32Array) {
    if (vertex.transform2D || vertex.hasWeight || !vertex.hasPosition) return;
    const sprites = primitive === PrimitiveType.Sprites;
    const strip = primitive === PrimitiveType.TriangleStrip;
    const fan = primitive === PrimitiveType.TriangleFan;
    const lineStrip = primitive === PrimitiveType.LineStrip;
    const group = sprites ? 6 : primitive === PrimitiveType.Points ? 1 : primitive <= PrimitiveType.LineStrip ? 2 : 3;
    const step = strip || fan || lineStrip ? 1 : group;
    const viewport = state.viewport;
    const depthClamp = state.clipPlane.enabled;
    const clipBehindNear = depthClamp && !sprites;
    const safeViewport = viewportInsideGuardBand(viewport, depthClamp);
    // Stay inside the GE guard band even when a point is outside the frustum.
    // Reserve a pixel for fixed-point rounding plus 1% for the reciprocal.
    // A sprite endpoint past the near plane still needs an in-range screen
    // position. With depth clamping, the guard bound can prove its XY range.
    const guard = sprites && (!depthClamp || trackNear) ? 0 : 0.99 * Math.min(
        (Math.min(viewport.x, guardBandLimit - viewport.x) - 1) / Math.abs(viewport.width),
        (Math.min(viewport.y, guardBandLimit - viewport.y) - 1) / Math.abs(viewport.height));
    const linear = maxLinearRowSum(matrix), translation = maxTranslation(matrix);
    let firstUnchecked = 0;
    const vertexCount = Math.floor(input.length / vertex.size);
    // Indexed draws can span a large vertex range while referencing very few
    // positions. Keep the full scan for near-plane detection and sprite pairs.
    const sparse = vertex.hasIndex && !sprites && !trackNear && indices.length * 2 < vertexCount;
    if (!sparse && bounds && safeViewport) {
        while (firstUnchecked < vertexCount &&
            boxInside(matrix, bounds, firstUnchecked / verticesPerBox * 6, linear, translation)) firstUnchecked += verticesPerBox;
        if (firstUnchecked >= vertexCount) return;
    }

    const flags = new Uint8Array(vertexCount);
    const position = clipPositionReader(vertex, input);
    const screen = (coordinate: number, reciprocal: number, scale: number, center: number) =>
        addViewportCenter(truncateFloat24(truncateFloat24(coordinate * reciprocal) * scale), center);

    let boundary = false, crossesNear = false;
    let transform: ReturnType<typeof gePositionTransform> | undefined;
    let coordinates: Float32Array | undefined;
    const countToCheck = sparse ? indices.length : vertexCount;
    const inside = sparse ? visitedInside : 0;
    for (let i = firstUnchecked; i < countToCheck; i++) {
        const index = sparse ? indices[i] : i;
        if (sparse && (index >= vertexCount || flags[index])) continue;
        if (!sparse && index !== firstUnchecked && bounds && safeViewport && index % verticesPerBox === 0 &&
            boxInside(matrix, bounds, index / verticesPerBox * 6, linear, translation)) {
            i += verticesPerBox - 1;
            continue;
        }
        const start = index * vertex.size + vertex.positionOffset;
        const x = position(start), y = position(start + vertex.positionSize), z = position(start + 2 * vertex.positionSize);
        if (safeViewport) {
            const mask = coarseClipMask(matrix, x, y, z, linear, translation, guard, depthClamp, clipBehindNear);
            if (mask >= 0) {
                flags[index] = mask || inside;
                boundary ||= mask !== 0;
                if (trackNear && (mask & 32)) crossesNear = true;
                continue;
            }
        }

        transform ??= gePositionTransform(matrix);
        coordinates ??= new Float32Array(4);
        transform(coordinates, x, y, z);
        const clipX = coordinates[0], clipY = coordinates[1], clipZ = coordinates[2], w = coordinates[3];
        let mask = clipPlaneMask(clipX, clipY, clipZ, w);
        if (clipBehindNear && clipZ < -w) {
            flags[index] = mask;
            boundary ||= mask !== 0;
            crossesNear = trackNear;
            continue;
        }
        const onNearPlane = clipBehindNear && clipZ === -w && w < 0;
        const reciprocal = geReciprocal(w);
        const screenX = screen(clipX, reciprocal, viewport.width, viewport.x);
        const screenY = screen(clipY, reciprocal, viewport.height, viewport.y);
        const screenZ = depthClamp ? 0 : screen(clipZ, reciprocal, viewport.depth, viewport.z);
        if (!((w > 0 || onNearPlane) && screenX >= 0 && screenX <= guardBandLimit && screenY >= 0 && screenY < guardBandLimit &&
            screenZ >= 0 && screenZ < 65536)) mask |= outOfRange;
        flags[index] = mask || inside;
        boundary ||= mask !== 0;
    }
    if (!boundary) return;

    const survives = (start: number) => {
        const first = indices[fan ? 0 : start];
        if (sprites) {
            const endpoint = (first >>> 2) * 2;
            return !((flags[endpoint] | flags[endpoint + 1]) & outOfRange) && !(flags[endpoint] & flags[endpoint + 1]);
        }
        let common = flags[first], combined = common;
        for (let vertex = 1; vertex < group; vertex++) {
            const mask = flags[indices[start + vertex]];
            common &= mask;
            combined |= mask;
        }
        return !(common & (visitedInside - 1)) && !(combined & outOfRange);
    };

    let rejected = 0;
    while (rejected + group <= indices.length && survives(rejected)) rejected += step;
    if (rejected + group > indices.length) return crossesNear ? {indices, primitive, crossesNear} : undefined;

    // Every primitive before the first rejection survived. Keep space for
    // the rest so a second visibility pass is unnecessary.
    const capacity = Math.floor((indices.length - group) / step) * group;
    let clipped = clipIndexScratch;
    if (capacity > clipped.length) {
        if (capacity <= maxRetainedClipIndices) {
            clipped = clipIndexScratch = new Uint32Array(2 ** Math.ceil(Math.log2(capacity)));
        } else {
            clipped = new Uint32Array(capacity);
        }
    }
    const write = (start: number, offset: number) => {
        if (strip && (start & 1)) {
            clipped[offset] = indices[start + 1];
            clipped[offset + 1] = indices[start];
            clipped[offset + 2] = indices[start + 2];
        } else {
            clipped[offset] = indices[fan ? 0 : start];
            for (let index = 1; index < group; index++) clipped[offset + index] = indices[start + index];
        }
    };
    let offset = 0;
    if (step === group) {
        clipped.set(indices.subarray(0, rejected));
        offset = rejected;
    } else {
        for (let start = 0; start < rejected; start += step, offset += group) write(start, offset);
    }
    for (let start = rejected + step; start + group <= indices.length; start += step) {
        if (!survives(start)) continue;
        write(start, offset);
        offset += group;
    }
    // The clipping cache can hold the output across later batches.
    return {indices: clipped.slice(0, offset), primitive: strip || fan ? PrimitiveType.Triangles : lineStrip ? PrimitiveType.Lines : primitive, crossesNear};
}

interface ClipVertex {
    coordinates: [number, number, number, number];
    color: number;
    fog: number;
}

interface ScreenVertex {
    x: number;
    y: number;
    z: number;
    color: number;
    fog: number;
}

function isPastNearPlane({coordinates: [, , z, w]}: ClipVertex) { return z < -w; }

function nearIntersection(inside: ClipVertex, outside: ClipVertex): ClipVertex {
    const a = inside.coordinates, b = outside.coordinates;
    const da = addViewportCenter(a[2], a[3]), db = addViewportCenter(b[2], b[3]);
    const inverseSpan = geReciprocal(truncateFloat24(addViewportCenter(da, -db)));
    const t = truncateProductFloat24(truncateFloat24(da) * inverseSpan);
    const coordinates = a.map((value, axis) => {
        const delta = truncateFloat24(addViewportCenter(b[axis], -value));
        return truncateFloat24(addViewportCenter(truncateProductFloat24(t * delta), value));
    }) as ClipVertex['coordinates'];
    const weight = Math.floor(t * 256 + 0.5);
    let color = 0;
    for (let shift = 0; shift < 32; shift += 8) {
        const first = (inside.color >>> shift) & 255, last = (outside.color >>> shift) & 255;
        color |= ((first * (256 - weight) + last * weight) >> 8) << shift;
    }
    const fog = (inside.fog * (256 - weight) + outside.fog * weight) >> 8;
    return {coordinates, color, fog};
}

function clipProjector(state: GpuState, matrix: Float32Array, format: VertexInfo, input: Uint8Array, fogMatrix?: Float32Array) {
    const source = new DataView(input.buffer, input.byteOffset, input.byteLength);
    const vertices = new Map<number, ClipVertex>();
    const {viewport, offset} = state;
    const depthClamp = state.clipPlane.enabled;
    const fogEnd = fogMatrix ? state.fog.far : 0, fogSlope = fogMatrix ? state.fog.dist : 0;

    const read = (index: number) => {
        let vertex = vertices.get(index);
        if (!vertex) {
            const base = index * format.size;
            const position = base + format.positionOffset;
            const x = truncateFloat24(source.getFloat32(position, true));
            const y = truncateFloat24(source.getFloat32(position + 4, true));
            const z = truncateFloat24(source.getFloat32(position + 8, true));
            const coordinates = [0, 1, 2, 3].map(row => geMatrixDot(matrix, row, x, y, z, 1)) as ClipVertex['coordinates'];
            let fog = 0;
            if (fogMatrix) {
                const viewZ = geMatrixDot(fogMatrix, 2, x, y, z, 1);
                const distance = truncateFloat24(addViewportCenter(viewZ, fogEnd));
                fog = Math.max(0, Math.min(255, Math.floor(truncateProductFloat24(distance * fogSlope) * 256)));
            }
            vertex = {coordinates, color: source.getUint32(base + format.colorOffset, true), fog};
            vertices.set(index, vertex);
        }
        return vertex;
    };

    const project = (vertex: ClipVertex) => {
        const [x, y, z, w] = vertex.coordinates;
        const inverseW = geReciprocal(w);
        const screen = (coord: number, size: number, center: number) =>
            addViewportCenter(truncateProductFloat24(truncateProductFloat24(coord * inverseW) * size), center);
        const sx = screen(x, viewport.width, viewport.x), sy = screen(y, viewport.height, viewport.y);
        if (!(sx >= 0 && sx < guardBandLimit && sy >= 0 && sy < guardBandLimit)) return;
        const sz = Math.floor(screen(z, viewport.depth, viewport.z));
        if (!depthClamp && !(w > 0 && sz >= 0 && sz <= 65535)) return;
        return {x: Math.floor(sx * 16) / 16 - offset.x, y: Math.floor(sy * 16) / 16 - offset.y,
            z: Math.max(0, Math.min(65535, sz)), color: vertex.color, fog: vertex.fog};
    };
    return {read, project};
}

function writeScreenVertex(output: DataView, format: VertexInfo, offset: number, vertex: ScreenVertex, color = vertex.color) {
    const position = offset + format.positionOffset;
    output.setFloat32(position, vertex.x, true);
    output.setFloat32(position + 4, vertex.y, true);
    output.setFloat32(position + 8, vertex.z, true);
    output.setUint32(offset + format.colorOffset, color, true);
}

export function projectLines(state: GpuState, matrix: Float32Array, format: VertexInfo, input: Uint8Array,
                             primitive: PrimitiveType, indices: Uint32Array) {
    const step = primitive === PrimitiveType.LineStrip ? 1 : 2;
    const count = Math.floor((indices.length + step - 2) / step);
    if (count > 2048) return;
    const output = new Uint8Array(Math.max(0, count) * 2 * format.size);
    const data = new DataView(output.buffer);
    const {read, project} = clipProjector(state, matrix, format, input);
    const depthClamp = state.clipPlane.enabled;
    let dest = 0;
    for (let pair = 0; pair + 1 < indices.length; pair += step) {
        const first = indices[pair], last = indices[pair + 1];
        if ((Math.max(first, last) + 1) * format.size > input.length) return;
        let a = read(first), b = read(last);
        if (depthClamp) {
            const firstOutside = isPastNearPlane(a), lastOutside = isPastNearPlane(b);
            if (firstOutside && lastOutside) continue;
            if (firstOutside) a = nearIntersection(b, a);
            if (lastOutside) b = nearIntersection(a, b);
        }
        const p = project(a), q = project(b);
        if (!p || !q) continue;
        const flatColor = state.shadeModel === ShadingModelEnum.Flat ? read(last).color : undefined;
        writeScreenVertex(data, format, dest, p, flatColor);
        writeScreenVertex(data, format, dest + format.size, q, flatColor);
        dest += 2 * format.size;
    }
    return output.subarray(0, dest);
}

export function projectTriangles(state: GpuState, matrix: Float32Array, format: VertexInfo, input: Uint8Array,
                                 primitive: PrimitiveType, indices: Uint32Array, fogMatrix?: Float32Array) {
    const count = primitive === PrimitiveType.Triangles ? Math.floor(indices.length / 3) : Math.max(0, indices.length - 2);
    if (count > 1024) return;
    const ids = new Uint32Array(3);
    const output = new Uint8Array(count * 6 * format.size);
    const fog = fogMatrix ? new Uint8Array(count * 6) : undefined;
    const data = new DataView(output.buffer);
    const {read, project} = clipProjector(state, matrix, format, input, fogMatrix);
    const flat = state.shadeModel === ShadingModelEnum.Flat;
    const cull = state.culling.enabled ? (state.culling.direction === CullingDirection.ClockWise ? 1 : -1) : 0;
    let dest = 0;

    const rasterTriangle = (a: ClipVertex, b: ClipVertex, c: ClipVertex, provokingColor: number) => {
        const p = project(a), q = project(b), r = project(c);
        if (!p || !q || !r) return;
        const area = (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
        if (!area || (cull && Math.sign(area) !== cull)) return;
        for (const vertex of [p, q, r]) {
            if (fog) fog[dest / format.size] = vertex.fog;
            writeScreenVertex(data, format, dest, vertex, flat ? provokingColor : vertex.color);
            dest += format.size;
        }
    };

    for (let triangle = 0; triangle < count; triangle++) {
        writeTriangleIndices(ids, 0, indices, primitive, 0, triangle);
        if (Math.max(...ids) * format.size + format.size > input.length) return;
        const v = Array.from(ids, read);
        const color = v[2].color;
        const outside = state.clipPlane.enabled ? v.map(isPastNearPlane) : undefined;
        const outsideCount = outside?.filter(Boolean).length ?? 0;
        if (!outside || outsideCount === 0) {
            rasterTriangle(v[0], v[1], v[2], color);
        } else if (outsideCount === 1) {
            // The GE splits the clipped quad from the vertex preceding the removed vertex.
            const clipped = outside.indexOf(true), a = v[(clipped + 2) % 3], b = v[(clipped + 1) % 3];
            const first = nearIntersection(a, v[clipped]), second = nearIntersection(b, v[clipped]);
            rasterTriangle(a, first, second, color);
            rasterTriangle(a, second, b, color);
        } else if (outsideCount === 2) {
            const inside = outside.indexOf(false), a = v[inside];
            rasterTriangle(a, nearIntersection(a, v[(inside + 1) % 3]), nearIntersection(a, v[(inside + 2) % 3]), color);
        }
    }
    return {vertices: output.subarray(0, dest), fog: fog?.subarray(0, dest / format.size)};
}

function clipPlaneMask(x: number, y: number, z: number, w: number) {
    return Number(x > w) | Number(-x > w) << 1 | Number(y > w) << 2 |
        Number(-y > w) << 3 | Number(z > w) << 4 | Number(-z > w) << 5;
}

function coarseClipMask(matrix: Float32Array, x: number, y: number, z: number, linear: number, translation: number,
                        guard: number, depthClamp: boolean, clipBehindNear: boolean) {
    // Use the full float24 transform whenever rounding could change a plane
    // comparison. The magnitude bound includes terms that cancel in the dot.
    const margin = clipMargin(Math.max(Math.abs(x), Math.abs(y), Math.abs(z), 1), linear, translation);
    const cx = matrix[0] * x + matrix[4] * y + matrix[8] * z + matrix[12];
    const cy = matrix[1] * x + matrix[5] * y + matrix[9] * z + matrix[13];
    const cz = matrix[2] * x + matrix[6] * y + matrix[10] * z + matrix[14];
    const w = matrix[3] * x + matrix[7] * y + matrix[11] * z + matrix[15];
    const xy = Math.max(Math.abs(cx), Math.abs(cy));
    if (Math.max(xy, Math.abs(cz)) + margin < w) return 0;
    // Depth-clamped points, lines and triangles use plane flags behind the near plane.
    // Keep every signed plane flag, including when W is negative.
    const planeMargin = 2 * margin, absW = Math.abs(w);
    if (clipBehindNear && cz + w < -planeMargin &&
        Math.abs(Math.abs(cx) - absW) > planeMargin && Math.abs(Math.abs(cy) - absW) > planeMargin &&
        Math.abs(Math.abs(cz) - absW) > planeMargin) return clipPlaneMask(cx, cy, cz, w);
    // Outside X or Y the same Z guarantee as for an interior vertex
    // still applies. Without depth clamping keep the precise screen-Z
    // test for points at or beyond either depth plane.
    if (!depthClamp && !(Math.abs(cz) + margin < w)) return -1;
    if (!(w > margin && xy + margin < (w - margin) * guard &&
        Math.abs(Math.abs(cx) - w) > margin && Math.abs(Math.abs(cy) - w) > margin &&
        Math.abs(Math.abs(cz) - w) > margin)) return -1;
    return clipPlaneMask(cx, cy, cz, w);
}
