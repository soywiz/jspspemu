import {addViewportCenter, geMatrixDot, geReciprocal, truncateFloat24} from './gpu_math';
import {GpuState, NumericEnum, PrimitiveType, VertexInfo} from './gpu_state';
import {readVertexComponent} from './gpu_vertex';

const guardBandLimit = 4095 + 15.5 / 16;
const outOfRange = 64;

export function clipPrimitives(state: GpuState, matrix: Float32Array, vertex: VertexInfo, input: Uint8Array,
                               primitive: PrimitiveType, indices: Uint32Array) {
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

    let boundary = false;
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
    if (surviving === count) return;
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
    return {indices: clipped, primitive: strip || fan ? PrimitiveType.Triangles : lineStrip ? PrimitiveType.Lines : primitive};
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
