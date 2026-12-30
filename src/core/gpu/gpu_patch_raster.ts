import {geColorPlane} from './gpu_immediate';
import {geInterpolationScale, geTriangleSetup} from './gpu_math';
import {NumericEnum, VertexInfo} from './gpu_state';

const rasterWidth = 512;
const rasterHeight = 272;

function clamp(value: number, max: number) {
    return Math.max(0, Math.min(max, value));
}

function readDepth(input: DataView, position: number) {
    return clamp(Math.trunc(input.getFloat32(position + 8, true)) || 0, 65535);
}

function writePosition(output: DataView, position: number, x: number, y: number, z: number) {
    output.setFloat32(position, x, true);
    output.setFloat32(position + 4, y, true);
    output.setFloat32(position + 8, z, true);
}

function coversPixel(u: number, v: number, du: number, dv: number) {
    // Rotating the axes turns the pixel's diamond into the square [-8, 8] × [-8, 8].
    let enter = 0, exit = 1;
    if (du) {
        const first = (-8 - u) / du, last = (8 - u) / du;
        enter = Math.max(enter, Math.min(first, last));
        exit = Math.min(exit, Math.max(first, last));
    } else if (Math.abs(u) > 8) return false;
    if (dv) {
        const first = (-8 - v) / dv, last = (8 - v) / dv;
        enter = Math.max(enter, Math.min(first, last));
        exit = Math.min(exit, Math.max(first, last));
    } else if (Math.abs(v) > 8) return false;
    if (enter > exit) return false;

    const endU = u + du, endV = v + dv;
    const endDistance = Math.max(Math.abs(endU), Math.abs(endV));
    // A line does not draw the diamond containing its final endpoint. On an edge,
    // the top half is closed and the bottom half is open in the line's major-axis coordinates.
    if (endDistance < 8 || (endDistance === 8 && endU < endV)) return false;
    const middle = (enter + exit) * 0.5;
    const midU = u + middle * du, midV = v + middle * dv;
    return Math.max(Math.abs(midU), Math.abs(midV)) < 8 || midU < midV;
}

export function rasterizeThroughLines(vertices: Uint8Array, indices: Uint16Array | Uint32Array, format: VertexInfo,
                                      smooth: boolean, buffer: Uint8Array, antialias = false, ends?: number[]) {
    const input = new DataView(vertices.buffer, vertices.byteOffset, vertices.byteLength);
    const output = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
    const {size, positionOffset, colorOffset} = format;
    const short = format.position === NumericEnum.Short;
    const coordinate = (offset: number) => short ? input.getInt16(offset, true) * 16 : Math.trunc(input.getFloat32(offset, true) * 16);
    const depth = (offset: number) => short ? input.getUint16(offset + 4, true) : readDepth(input, offset);
    let dest = 0;
    for (let index = 0; index < indices.length; index += 2) {
        const first = indices[index] * size, last = indices[index + 1] * size;
        const x = coordinate(first + positionOffset);
        const y = coordinate(first + positionOffset + format.positionSize);
        const endX = coordinate(last + positionOffset);
        const endY = coordinate(last + positionOffset + format.positionSize);
        if (!(Math.max(Math.abs(x), Math.abs(y), Math.abs(endX), Math.abs(endY)) <= 524288)) return;
        const dx = endX - x, dy = endY - y;
        if (!dx && !dy) continue;

        const across = Math.abs(dx) > Math.abs(dy);
        const start = across ? x : y, otherStart = across ? y : x;
        const along = across ? dx : dy, otherDelta = across ? dy : dx;
        const end = start + along;
        const from = Math.max(0, Math.floor(Math.min(start, end) / 16) - 1);
        const until = Math.min((across ? rasterWidth : rasterHeight) - 1, Math.floor(Math.max(start, end) / 16) + 1);
        const minorLimit = (across ? rasterHeight : rasterWidth) - 1;
        const direction = Math.sign(along);
        const scale = geInterpolationScale(Math.abs(along));
        const z = depth(first + positionOffset);
        const endZ = depth(last + positionOffset);
        const dz = Math.floor((endZ - z) * scale);
        const firstColor = format.hasColor ? input.getUint32((smooth ? first : last) + colorOffset, true) : 0;
        const lastColor = format.hasColor ? input.getUint32(last + colorOffset, true) : 0;
        const rgba = [0, 8, 16, 24].map(shift => (firstColor >>> shift) & 255);
        const gradient = rgba.map((channel, i) => Math.floor((((lastColor >>> (8 * i)) & 255) - channel) * scale));
        const coverageSlope = antialias ? Math.floor(-16 * otherDelta * scale) : 0;

        for (let major = from; major <= until; major++) {
            const center = major * 16 + 8;
            const distance = center - start;
            const minor = Math.floor((otherStart + distance * otherDelta / along) / 16);
            const walk = distance * direction;
            for (let candidate = Math.max(0, minor - 1); candidate <= Math.min(minorLimit, minor + 1); candidate++) {
                const offset = otherStart - (candidate * 16 + 8);
                if (!coversPixel(offset - distance, -offset - distance, along + otherDelta, along - otherDelta)) continue;
                if (dest + size > buffer.byteLength) return;
                const px = across ? major : candidate, py = across ? candidate : major;
                const pz = clamp(z + Math.floor(dz * walk / 16384), 65535);
                if (short) {
                    output.setInt16(dest + positionOffset, px, true);
                    output.setInt16(dest + positionOffset + 2, py, true);
                    output.setUint16(dest + positionOffset + 4, pz, true);
                } else writePosition(output, dest + positionOffset, px, py, pz);
                for (let channel = 0; format.hasColor && channel < 4; channel++) {
                    output.setUint8(dest + colorOffset + channel, clamp(rgba[channel] + Math.floor(gradient[channel] * walk / 16384), 255));
                }
                if (antialias && format.hasColor) {
                    // The GE attenuates alpha using the minor-axis distance from the line.
                    const distance = Math.floor(-offset * 16 + coverageSlope * walk / 16384);
                    output.setUint8(dest + colorOffset + 3, Math.max(0, 128 - Math.abs(distance)));
                }
                dest += size;
            }
        }
        if (ends && dest / size !== (ends[ends.length - 1] ?? 0)) ends.push(dest / size);
    }
    return buffer.subarray(0, dest);
}

export interface TriangleFog {
    factors: Uint8Array;
    color: number;
}

export interface DepthRectangle {
    left: number;
    top: number;
    right: number;
    bottom: number;
}

export class SmallDepthBuffer {
    readonly pixels: Uint16Array;
    readonly width: number;

    constructor(readonly rect: DepthRectangle, clear: number) {
        this.width = rect.right - rect.left;
        this.pixels = new Uint16Array(this.width * (rect.bottom - rect.top)).fill(clear);
    }

    // The projected vertices already carry the provoking vertex's color.
    // Lighting with full global ambient alpha preserves that vertex's alpha.
    draw(vertices: Uint8Array, format: VertexInfo, scissor: DepthRectangle) {
        const view = new DataView(vertices.buffer, vertices.byteOffset, vertices.byteLength);
        const points = [{x: 0, y: 0, z: 0}, {x: 0, y: 0, z: 0}, {x: 0, y: 0, z: 0}];
        const [a, b, c] = points;
        for (let base = 0; base < view.byteLength; base += 3 * format.size) {
            if (!view.getUint8(base + format.colorOffset + 3)) continue;
            for (let i = 0; i < 3; i++) {
                const position = base + i * format.size + format.positionOffset;
                const point = points[i];
                point.x = view.getFloat32(position, true);
                point.y = view.getFloat32(position + 4, true);
                point.z = readDepth(view, position);
            }
            const left = Math.max(scissor.left, Math.ceil(Math.min(a.x, b.x, c.x) - 0.5));
            const right = Math.min(scissor.right - 1, Math.floor(Math.max(a.x, b.x, c.x) - 0.5));
            const top = Math.max(scissor.top, Math.ceil(Math.min(a.y, b.y, c.y) - 0.5));
            const bottom = Math.min(scissor.bottom - 1, Math.floor(Math.max(a.y, b.y, c.y) - 0.5));
            if (left > right || top > bottom) continue;
            const triangle = geTriangleSetup(points);
            if (!triangle) continue;
            const depth = triangle.plane([a.z, b.z, c.z], 0);
            if (!depth) return false;
            const [edge0, edge1, edge2] = triangle.coverage();
            for (let y = top; y <= bottom; y++) {
                const sy = y * 16 + 8;
                const start0 = edge0.base + edge0.y * sy, start1 = edge1.base + edge1.y * sy, start2 = edge2.base + edge2.y * sy;
                const row = (y - this.rect.top) * this.width - this.rect.left;
                for (let x = left; x <= right; x++) {
                    const sx = x * 16 + 8;
                    if (start0 + edge0.x * sx < 0 || start1 + edge1.x * sx < 0 || start2 + edge2.x * sx < 0) continue;
                    const value = clamp(Math.floor((depth.base + depth.dx * sx + depth.dy * sy) / 16384), 65535);
                    this.pixels[row + x] = Math.max(value, this.pixels[row + x]);
                }
            }
        }
        return true;
    }
}

// Two triangles with a shared diagonal and uniform attributes cover a rectangle
// of GE pixel centers. Draw the edges of those pixels at host resolution.
export function rasterizeFlatRectangle(input: DataView, indices: Uint32Array, format: VertexInfo, fog?: TriangleFog) {
    if (indices.length !== 6) return;
    const {size, positionOffset, colorOffset} = format;
    const points = [];
    const color = input.getUint32(indices[0] * size + colorOffset, true);
    const depth = readDepth(input, indices[0] * size + positionOffset);
    const factor = fog?.factors[indices[0]];
    if (fog && factor === undefined) return;
    let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
    for (const index of indices) {
        const base = index * size, position = base + positionOffset;
        if (input.getUint32(base + colorOffset, true) !== color || readDepth(input, position) !== depth ||
            fog?.factors[index] !== factor) return;
        const x = Math.trunc(input.getFloat32(position, true) * 16) / 16;
        const y = Math.trunc(input.getFloat32(position + 4, true) * 16) / 16;
        if (!(Math.abs(x) <= 4096 && Math.abs(y) <= 4096)) return;
        points.push({x, y});
        left = Math.min(left, x);
        right = Math.max(right, x);
        top = Math.min(top, y);
        bottom = Math.max(bottom, y);
    }
    if (left === right || top === bottom) return;
    let first = 0, second = 0;
    for (let i = 0; i < points.length; i++) {
        const {x, y} = points[i];
        if ((x !== left && x !== right) || (y !== top && y !== bottom)) return;
        const corner = 1 << (Number(x === right) + 2 * Number(y === bottom));
        if (i < 3) {
            if (first & corner) return;
            first |= corner;
        } else {
            if (second & corner) return;
            second |= corner;
        }
    }
    const diagonal = first & second;
    if (diagonal !== 0b1001 && diagonal !== 0b0110) return;

    left = Math.max(0, Math.ceil(left - 0.5));
    top = Math.max(0, Math.ceil(top - 0.5));
    right = Math.min(rasterWidth, Math.ceil(right - 0.5));
    bottom = Math.min(rasterHeight, Math.ceil(bottom - 0.5));
    if (left >= right || top >= bottom) return;

    let shaded = color;
    if (fog && factor !== undefined) {
        shaded &= 0xff000000;
        for (let shift = 0; shift < 24; shift += 8) {
            const component = (color >>> shift) & 255, fogComponent = (fog.color >>> shift) & 255;
            shaded |= ((component * factor + fogComponent * (255 - factor) + 255) >> 8) << shift;
        }
    }
    const pixels = new Uint8Array(6 * size);
    const output = new DataView(pixels.buffer);
    for (const [i, corner] of [0, 1, 3, 0, 3, 2].entries()) {
        const start = i * size;
        writePosition(output, start + positionOffset, corner & 1 ? right : left, corner & 2 ? bottom : top, depth);
        output.setUint32(start + colorOffset, shaded, true);
    }
    return pixels;
}

export function rasterizeThroughTriangles(vertices: Uint8Array, indices: Uint16Array | Uint32Array, format: VertexInfo,
                                          smooth: boolean, buffer: Uint8Array, fog?: TriangleFog) {
    const input = new DataView(vertices.buffer, vertices.byteOffset, vertices.byteLength);
    const output = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
    const {size, positionOffset, colorOffset} = format;
    let dest = 0, samples = 0;
    for (let index = 0; index < indices.length; index += 3) {
        const points = [0, 1, 2].map(corner => {
            const base = indices[index + corner] * size;
            const position = base + positionOffset;
            return {
                x: Math.trunc(input.getFloat32(position, true) * 16) / 16,
                y: Math.trunc(input.getFloat32(position + 4, true) * 16) / 16,
                z: readDepth(input, position),
                color: input.getUint32(base + colorOffset, true),
            };
        });
        const [a, b, c] = points;
        const triangle = geTriangleSetup(points);
        if (!triangle) continue;
        const left = Math.max(0, Math.ceil(Math.min(a.x, b.x, c.x) - 0.5));
        const top = Math.max(0, Math.ceil(Math.min(a.y, b.y, c.y) - 0.5));
        const right = Math.min(rasterWidth - 1, Math.floor(Math.max(a.x, b.x, c.x) - 0.5));
        const bottom = Math.min(rasterHeight - 1, Math.floor(Math.max(a.y, b.y, c.y) - 0.5));
        if (right < left || bottom < top) continue;
        samples += (right - left + 1) * (bottom - top + 1);
        if (samples > rasterWidth * rasterHeight * 2) return;

        const [edge0, edge1, edge2] = triangle.coverage();
        const variedColor = smooth && (a.color !== c.color || b.color !== c.color);
        const variedDepth = a.z !== c.z || b.z !== c.z;
        const color = variedColor ? geColorPlane(points) : undefined;
        const z = variedDepth ? triangle.plane([a.z, b.z, c.z], 0) : undefined;
        if ((variedColor && !color) || (variedDepth && !z)) return;
        const fogValues = fog ? [0, 1, 2].map(corner => fog.factors[indices[index + corner]]) : undefined;
        const fogPlane = fogValues ? triangle.plane(fogValues, 0) : undefined;
        if (fogValues && !fogPlane) return;
        const fogColor = fog ? [0, 8, 16].map(shift => (fog.color >>> shift) & 255) : undefined;
        for (let y = top; y <= bottom; y++) {
            const sy = y * 16 + 8;
            const start0 = edge0.base + edge0.y * sy, start1 = edge1.base + edge1.y * sy, start2 = edge2.base + edge2.y * sy;
            for (let x = left; x <= right; x++) {
                const sx = x * 16 + 8;
                if (start0 + edge0.x * sx < 0 || start1 + edge1.x * sx < 0 || start2 + edge2.x * sx < 0) continue;
                if (dest + size > buffer.byteLength) return;
                const depth = z ? clamp(Math.floor((z.base + z.dx * sx + z.dy * sy) / 16384), 65535) : c.z;
                writePosition(output, dest + positionOffset, x, y, depth);
                output.setUint32(dest + colorOffset, c.color, true);
                if (color) {
                    for (let channel = 0; channel < 4; channel++) {
                        const value = (color.base[channel] + color.dx[channel] * sx + color.dy[channel] * sy) >> 14;
                        output.setUint8(dest + colorOffset + channel, clamp(value, 255));
                    }
                }
                if (fogPlane && fogColor) {
                    const factor = clamp(Math.floor((fogPlane.base + fogPlane.dx * sx + fogPlane.dy * sy) / 16384), 255);
                    for (let channel = 0; channel < 3; channel++) {
                        const offset = dest + colorOffset + channel;
                        output.setUint8(offset, (output.getUint8(offset) * factor + fogColor[channel] * (255 - factor) + 255) >> 8);
                    }
                }
                dest += size;
            }
        }
    }
    return buffer.subarray(0, dest);
}
