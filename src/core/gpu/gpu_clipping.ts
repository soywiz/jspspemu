import {addViewportCenter, geMatrixDot, geReciprocal, truncateFloat24, truncateProductFloat24} from './gpu_math';
import {CullingDirection, GpuState, NumericEnum, PrimitiveType, ShadingModelEnum, VertexInfo} from './gpu_state';
import {readVertexComponent, writeTriangleIndices} from './gpu_vertex';

const guardBandLimit = 4095 + 15.5 / 16;
const outOfRange = 64;

export function clipPrimitives(state: GpuState, matrix: Float32Array, vertex: VertexInfo, input: Uint8Array,
                               primitive: PrimitiveType, indices: Uint32Array, trackNear = false) {
    if (vertex.transform2D || vertex.hasWeight || !vertex.hasPosition) return;
    const sprites = primitive === PrimitiveType.Sprites;
    const strip = primitive === PrimitiveType.TriangleStrip;
    const fan = primitive === PrimitiveType.TriangleFan;
    const lineStrip = primitive === PrimitiveType.LineStrip;
    const group = sprites ? 6 : primitive === PrimitiveType.Points ? 1 : primitive <= PrimitiveType.LineStrip ? 2 : 3;
    const step = strip || fan || lineStrip ? 1 : group;
    const viewport = state.viewport;
    const depthClamp = state.clipPlane.enabled;
    const view = new DataView(input.buffer, input.byteOffset, input.byteLength);
    const flags = new Uint8Array(input.length / vertex.size);
    const positionScale = vertex.position === NumericEnum.Byte ? 128 : vertex.position === NumericEnum.Short ? 32768 : 1;
    const safeViewport = viewport.x > Math.abs(viewport.width) + 1 &&
        viewport.x + Math.abs(viewport.width) < guardBandLimit - 1 &&
        viewport.y > Math.abs(viewport.height) + 1 &&
        viewport.y + Math.abs(viewport.height) < guardBandLimit - 1 &&
        (depthClamp || (viewport.z >= Math.abs(viewport.depth) && viewport.z + Math.abs(viewport.depth) <= 65535));
    let matrixMagnitude = 0;
    for (let row = 0; row < 4; row++) {
        const terms = Math.abs(matrix[row]) + Math.abs(matrix[row + 4]) + Math.abs(matrix[row + 8]) + Math.abs(matrix[row + 12]);
        matrixMagnitude = Math.max(matrixMagnitude, terms);
    }
    const screen = (coordinate: number, reciprocal: number, scale: number, center: number) =>
        addViewportCenter(truncateFloat24(truncateFloat24(coordinate * reciprocal) * scale), center);

    let boundary = false, crossesNear = false;
    for (let index = 0; index < flags.length; index++) {
        const start = index * vertex.size + vertex.positionOffset;
        const x = truncateFloat24(readVertexComponent(view, start, vertex.position) / positionScale);
        const y = truncateFloat24(readVertexComponent(view, start + vertex.positionSize, vertex.position) / positionScale);
        const z = truncateFloat24(readVertexComponent(view, start + 2 * vertex.positionSize, vertex.position) / positionScale);
        if (safeViewport && comfortablyInside(matrix, x, y, z, matrixMagnitude)) continue;

        const clipX = geMatrixDot(matrix, 0, x, y, z, 1), clipY = geMatrixDot(matrix, 1, x, y, z, 1);
        const clipZ = geMatrixDot(matrix, 2, x, y, z, 1), w = geMatrixDot(matrix, 3, x, y, z, 1);
        let mask = Number(clipX > w) | Number(-clipX > w) << 1 |
            Number(clipY > w) << 2 | Number(-clipY > w) << 3 |
            Number(clipZ > w) << 4 | Number(-clipZ > w) << 5;
        if (depthClamp && !sprites && clipZ < -w) {
            flags[index] = mask;
            boundary ||= mask !== 0;
            crossesNear = trackNear;
            continue;
        }
        const onNearPlane = depthClamp && !sprites && clipZ === -w && w < 0;
        const reciprocal = geReciprocal(w);
        const screenX = screen(clipX, reciprocal, viewport.width, viewport.x);
        const screenY = screen(clipY, reciprocal, viewport.height, viewport.y);
        const screenZ = depthClamp ? 0 : screen(clipZ, reciprocal, viewport.depth, viewport.z);
        if (!((w > 0 || onNearPlane) && screenX >= 0 && screenX <= guardBandLimit && screenY >= 0 && screenY < guardBandLimit &&
            screenZ >= 0 && screenZ < 65536)) mask |= outOfRange;
        flags[index] = mask;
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
        return !common && !(combined & outOfRange);
    };

    let surviving = 0;
    for (let start = 0; start + group <= indices.length; start += step) surviving += Number(survives(start));
    const count = Math.max(0, Math.floor((indices.length - group) / step) + 1);
    if (surviving === count) return crossesNear ? {indices, primitive, crossesNear} : undefined;
    const clipped = new Uint32Array(surviving * group);
    let offset = 0;
    for (let start = 0; start + group <= indices.length; start += step) {
        if (!survives(start)) continue;
        if (strip && (start & 1)) {
            clipped[offset++] = indices[start + 1];
            clipped[offset++] = indices[start];
            clipped[offset++] = indices[start + 2];
        } else {
            clipped[offset++] = indices[fan ? 0 : start];
            for (let index = 1; index < group; index++) clipped[offset++] = indices[start + index];
        }
    }
    return {indices: clipped, primitive: strip || fan ? PrimitiveType.Triangles : lineStrip ? PrimitiveType.Lines : primitive, crossesNear};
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

function comfortablyInside(matrix: Float32Array, x: number, y: number, z: number, matrixMagnitude: number) {
    // Only use ordinary floating point to rule out clearly interior vertices. The magnitude of the
    // dot-product terms bounds rounding error even when large terms cancel.
    const margin = Math.max(Math.abs(x), Math.abs(y), Math.abs(z), 1) * matrixMagnitude / 4096;
    const cx = matrix[0] * x + matrix[4] * y + matrix[8] * z + matrix[12];
    const cy = matrix[1] * x + matrix[5] * y + matrix[9] * z + matrix[13];
    const cz = matrix[2] * x + matrix[6] * y + matrix[10] * z + matrix[14];
    const w = matrix[3] * x + matrix[7] * y + matrix[11] * z + matrix[15];
    return Math.max(Math.abs(cx), Math.abs(cy), Math.abs(cz)) + margin < w;
}
