import {spriteTexturePlaneWords} from '../gpu_sprite';
import type {VertexInfo} from '../gpu_state';

export const spriteTapHeaderWords = 4;
export const spriteTapWords = spriteTexturePlaneWords + 1;
const minTaps = 4;
const maxTaps = 16;

// Adjacent integer translations of a through sprite can be drawn as one
// rectangle with the original texture plane and modulation for each tap.
export function packAdditiveSpriteTaps(input: Uint8Array, indices: Uint32Array, sourcePlanes: Int32Array,
                                       format: VertexInfo, pitch: number) {
    const stride = format.size;
    const spriteCount = input.length / (4 * stride);
    if (!Number.isInteger(spriteCount) || spriteCount < minTaps || indices.length !== spriteCount * 6) return;
    const source = new DataView(input.buffer, input.byteOffset, input.byteLength);
    const position = (vertex: number, axis: number) => source.getInt16(vertex * stride + format.positionOffset + axis * 2, true);
    const dx = position(4, 0) - position(0, 0);
    const dy = position(4, 1) - position(0, 1);
    const axis = dx === 0 && Math.abs(dy) === 1 ? 1 : dy === 0 && Math.abs(dx) === 1 ? 0 : -1;
    if (axis < 0) return;
    const step = axis ? dy : dx;
    const translated = (first: number, next: number, delta: number) => {
        for (let corner = 0; corner < 4; corner++) {
            if (position(next + corner, axis) !== position(first + corner, axis) + delta ||
                position(next + corner, 1 - axis) !== position(first + corner, 1 - axis)) return false;
        }
        return true;
    };
    let taps = 1;
    while (taps < Math.min(spriteCount, maxTaps + 1) && translated(0, taps * 4, taps * step)) taps++;
    if (taps < minTaps || taps > maxTaps || spriteCount % taps) return;

    const groups = spriteCount / taps;
    const planeStride = spriteTapHeaderWords + taps * spriteTapWords;
    const vertices = new Uint8Array(groups * 4 * stride);
    const output = new DataView(vertices.buffer);
    const planes = new Int32Array(groups * planeStride);
    const packed = new Uint32Array(groups * 6);
    for (let group = 0; group < groups; group++) {
        const first = group * taps;
        const vertex = first * 4;
        const lower = Math.min(position(vertex, axis), position(vertex + 1, axis));
        const upper = Math.max(position(vertex, axis), position(vertex + 1, axis));
        if (lower === upper) return;
        const lo = lower + Math.min(0, (taps - 1) * step);
        const hi = upper + Math.max(0, (taps - 1) * step);
        // Keep draws whose right edge crosses the pitch on the row-wrap path.
        if ((axis ? Math.max(position(vertex, 0), position(vertex + 1, 0)) : hi) > pitch) return;

        const start = group * planeStride;
        planes[start] = axis;
        planes[start + 1] = lo * 16;
        planes[start + 2] = (lo + upper - lower) * 16;
        planes[start + 3] = taps;
        for (let tap = 0; tap < taps; tap++) {
            const sprite = first + tap;
            const sourcePlane = sprite * spriteTexturePlaneWords;
            if (!sourcePlanes[sourcePlane + 4] || !translated(vertex, sprite * 4, tap * step)) return;
            const slot = step === 1 ? tap : taps - 1 - tap;
            const offset = start + spriteTapHeaderWords + slot * spriteTapWords;
            planes.set(sourcePlanes.subarray(sourcePlane, sourcePlane + spriteTexturePlaneWords), offset);
            const firstIndex = first * 6;
            for (let index = 0; index < 6; index++) {
                const corner = indices[firstIndex + index] - vertex;
                if (corner > 3 || corner < 0 || indices[sprite * 6 + index] !== sprite * 4 + corner) return;
            }
            const color = source.getUint32(sprite * 4 * stride + format.colorOffset, true);
            // Expanded sprites copy the provoking color to all four vertices.
            for (let corner = 1; corner < 4; corner++) {
                if (source.getUint32((sprite * 4 + corner) * stride + format.colorOffset, true) !== color) return;
            }
            planes[offset + spriteTexturePlaneWords] = color;
        }
        vertices.set(input.subarray(vertex * stride, (vertex + 4) * stride), group * 4 * stride);
        for (let corner = 0; corner < 4; corner++) {
            const coordinate = position(vertex + corner, axis);
            output.setInt16((group * 4 + corner) * stride + format.positionOffset + axis * 2, coordinate === lower ? lo : hi, true);
        }
        for (let index = 0; index < 6; index++) packed[group * 6 + index] = group * 4 + indices[first * 6 + index] - vertex;
    }
    return {vertices, planes, indices: packed, planeStride};
}
