import {addViewportCenter, geTexturePlane, geTriangleSetup, truncateFloat24} from './gpu_math';
import {NumericEnum, TextureProjectionMapMode, TextureState, VertexInfo, ViewPort} from './gpu_state';
import {readVertexComponent as readComponent, readVertexNormal} from './gpu_vertex';

interface SpriteTextureProjection {
    state: TextureState;
    carriedNormal: Float32Array;
    carriedTexcoord: Float32Array;
}

interface SpriteViewport extends Pick<ViewPort, 'x' | 'y' | 'width' | 'height'> {
    offsetX: number;
    offsetY: number;
}

export const spriteTexturePlaneStride = 7 * 4;

export class SpriteTexturePlaneBuffer {
    private words = new Int32Array(0);
    private scales = new Float32Array(0);

    build(input: Uint8Array, format: VertexInfo, width: number, height: number) {
        const count = input.length / format.size;
        const length = count * (spriteTexturePlaneStride / 4);
        if (this.words.length < length) {
            this.words = new Int32Array(length);
            this.scales = new Float32Array(this.words.buffer);
        }
        const view = new DataView(input.buffer, input.byteOffset, input.byteLength);
        const textureScale = format.texture === NumericEnum.Byte ? 128 : 1;
        for (let first = 0, offset = 0; first < count; first += 4) {
            const corners = [0, 1, 2, 3].map(corner => {
                const base = (first + corner) * format.size;
                const position = base + format.positionOffset;
                const texture = base + format.textureOffset;
                return {
                    x: Math.trunc(readComponent(view, position, format.position) * 16) / 16,
                    y: Math.trunc(readComponent(view, position + format.positionSize, format.position) * 16) / 16,
                    s: truncateFloat24(readComponent(view, texture, format.texture, true) / (textureScale * width)),
                    t: truncateFloat24(readComponent(view, texture + format.textureSize, format.texture, true) / (textureScale * height)),
                };
            });
            const right = corners[0].x < corners[1].x, down = corners[0].y < corners[1].y;
            const rotated = right !== down;
            // The expander stores the two guest endpoints, then the corners formed by swapping one axis.
            const triangle = (right ? down ? [0, 2, 3] : [0, 1, 2] : down ? [2, 0, 1] : [1, 3, 2]).map(corner => corners[corner]);
            const setup = geTriangleSetup(triangle);
            const s = setup && geTexturePlane(setup, triangle.map(corner => corner.s));
            const t = setup && geTexturePlane(setup, triangle.map(corner => corner.t));
            for (let vertex = 0; vertex < 4; vertex++, offset += spriteTexturePlaneStride / 4) {
                if (s && t) {
                    this.words[offset] = s.base;
                    this.words[offset + 1] = t.base;
                    this.words[offset + 2] = rotated ? s.dy : s.dx;
                    this.words[offset + 3] = rotated ? t.dx : t.dy;
                    this.scales[offset + 4] = s.scale;
                    this.scales[offset + 5] = t.scale;
                    this.scales[offset + 6] = Number(rotated);
                } else {
                    this.scales[offset + 4] = 0;
                }
            }
        }
        return this.words.subarray(0, length);
    }
}

// Interleaved XYZ, UVQ, and packed color for WebGPU. Each rectangle has the
// same corner order as OptimizedDrawBuffer.addVerticesIndicesSprite.
export class ProjectedSpriteBuffer {
    static readonly positionOffset = 0;
    static readonly textureOffset = 12;
    static readonly colorOffset = 24;
    static readonly stride = 28;
    static readonly sourcePositionOffset = 28;
    static readonly lightNormalOffset = 40;
    static readonly withSourceStride = 40;
    static readonly litStride = 52;
    private vertices = new Float32Array(0);
    private colors = new Uint32Array(this.vertices.buffer);
    private first = new Float32Array(6);
    private second = new Float32Array(6);
    private firstTexture = new Float32Array(3);
    private secondTexture = new Float32Array(3);
    private normal = new Float32Array(3);
    private xSpan = new Float32Array(4);
    private ySpan = new Float32Array(4);

    expand(input: Uint8Array, format: VertexInfo, matrix: Float32Array,
           viewport: SpriteViewport, bones?: Float32Array[], lightingNormal?: Float32Array,
           texture?: SpriteTextureProjection, includeSourcePosition = false) {
        const data = new DataView(input.buffer, input.byteOffset, input.byteLength);
        const pairSize = 2 * format.size;
        const stride = lightingNormal ? ProjectedSpriteBuffer.litStride :
            includeSourcePosition ? ProjectedSpriteBuffer.withSourceStride : ProjectedSpriteBuffer.stride;
        const wordsPerVertex = stride / Float32Array.BYTES_PER_ELEMENT;
        const wordsPerSprite = 4 * wordsPerVertex;
        const length = pairSize ? Math.floor(input.byteLength / pairSize) * wordsPerSprite : 0;
        if (this.vertices.length < length) {
            this.vertices = new Float32Array(length);
            this.colors = new Uint32Array(this.vertices.buffer);
        }

        const positionScale = format.position === NumericEnum.Byte ? 128 :
            format.position === NumericEnum.Short ? 32768 : 1;
        const a = this.first;
        const b = this.second;
        for (let offset = 0, out = 0; out < length; offset += pairSize, out += wordsPerSprite) {
            const second = offset + format.size;
            if (lightingNormal && format.hasNormal) readVertexNormal(lightingNormal, data, second, format, bones);
            if (!this.project(a, data, offset, format, matrix, positionScale, bones) ||
                !this.project(b, data, second, format, matrix, positionScale, bones)) {
                // Keep the index buffer valid while discarding rectangles behind the eye.
                this.vertices.fill(0, out, out + wordsPerSprite);
                continue;
            }

            const textureA = offset + format.textureOffset;
            const textureB = second + format.textureOffset;
            let uA = readComponent(data, textureA, format.texture, true);
            let vA = readComponent(data, textureA + format.textureSize, format.texture, true);
            let uB = readComponent(data, textureB, format.texture, true);
            let vB = readComponent(data, textureB + format.textureSize, format.texture, true);
            let qA = 1, qB = 1;
            if (texture) {
                const ta = this.firstTexture, tb = this.secondTexture;
                this.projectTexture(ta, a, uA, vA, data, offset, format, texture, bones);
                this.projectTexture(tb, b, uB, vB, data, second, format, texture, bones);
                [uA, vA, qA] = ta;
                [uB, vB, qB] = tb;
            }
            const colorOffset = second + format.colorOffset;
            const color = format.colorSize === 4 ? data.getUint32(colorOffset, true) :
                format.colorSize === 2 ? data.getUint16(colorOffset, true) : 0;
            // The GE swaps the mixed corners' UVs when the X and Y directions
            // oppose each other in PSP screen coordinates.
            const dx = (b[0] - a[0]) * viewport.width;
            const dy = (b[1] - a[1]) * viewport.height;
            const rotateUV = dx * dy < 0;
            alignSpriteSpan(this.xSpan, a[0], b[0], viewport.width, viewport.x, viewport.offsetX, 6);
            alignSpriteSpan(this.ySpan, a[1], b[1], viewport.height, viewport.y, viewport.offsetY, dx > 0 && dy < 0 ? 6 : 7);

            // Changing the covered pixels must leave UVs on the original interpolation plane.
            const x = this.xSpan, y = this.ySpan;
            const uSpan = rotateUV ? y : x;
            const vSpan = rotateUV ? x : y;
            // Q follows the same pair of edges as U when the mixed corners are swapped.
            const du = uB - uA, dv = vB - vA, dq = qB - qA;
            uB = uA + uSpan[3] * du;
            vB = vA + vSpan[3] * dv;
            qB = qA + uSpan[3] * dq;
            uA += uSpan[2] * du;
            vA += vSpan[2] * dv;
            qA += uSpan[2] * dq;
            this.writeCorner(out, x[0], y[0], b[2], uA, vA, qA, color);
            this.writeCorner(out + wordsPerVertex, x[1], y[1], b[2], uB, vB, qB, color);
            this.writeCorner(out + 2 * wordsPerVertex, x[1], y[0], b[2], rotateUV ? uA : uB, rotateUV ? vB : vA, rotateUV ? qA : qB, color);
            this.writeCorner(out + 3 * wordsPerVertex, x[0], y[1], b[2], rotateUV ? uB : uA, rotateUV ? vA : vB, rotateUV ? qB : qA, color);
            if (lightingNormal || includeSourcePosition) this.writeSource(out, wordsPerVertex, lightingNormal);
        }
        return this.vertices.subarray(0, length);
    }

    private project(out: Float32Array, data: DataView, offset: number, format: VertexInfo,
                    matrix: Float32Array, scale: number, bones?: Float32Array[]) {
        const position = offset + format.positionOffset;
        let x = readComponent(data, position, format.position) / scale;
        let y = readComponent(data, position + format.positionSize, format.position) / scale;
        let z = readComponent(data, position + 2 * format.positionSize, format.position) / scale;

        if (bones && format.hasWeight) {
            let skinnedX = 0, skinnedY = 0, skinnedZ = 0, total = 0;
            for (let n = 0; n < format.realWeightCount; n++) {
                const weight = readComponent(data, offset + format.oneWeightOffset(n), format.weight);
                const bone = bones[n];
                skinnedX += weight * (bone[0] * x + bone[3] * y + bone[6] * z + bone[9]);
                skinnedY += weight * (bone[1] * x + bone[4] * y + bone[7] * z + bone[10]);
                skinnedZ += weight * (bone[2] * x + bone[5] * y + bone[8] * z + bone[11]);
                total += weight;
            }
            x = skinnedX / total;
            y = skinnedY / total;
            z = skinnedZ / total;
        }

        // Project both ends of the diagonal before constructing any corners.
        const w = matrix[3] * x + matrix[7] * y + matrix[11] * z + matrix[15];
        if (!(w > 0) || !Number.isFinite(w)) return false;
        out[0] = (matrix[0] * x + matrix[4] * y + matrix[8] * z + matrix[12]) / w;
        out[1] = (matrix[1] * x + matrix[5] * y + matrix[9] * z + matrix[13]) / w;
        out[2] = (matrix[2] * x + matrix[6] * y + matrix[10] * z + matrix[14]) / w;
        out[3] = x;
        out[4] = y;
        out[5] = z;
        return Number.isFinite(out[0]) && Number.isFinite(out[1]) && Number.isFinite(out[2]);
    }

    private projectTexture(out: Float32Array, position: Float32Array, u: number, v: number, data: DataView,
                           offset: number, format: VertexInfo, texture: SpriteTextureProjection,
                           bones?: Float32Array[]) {
        const mode = texture.state.textureProjectionMapMode;
        let x = position[3], y = position[4], z = position[5];
        if (mode === TextureProjectionMapMode.GU_UV) {
            const scale = format.texture === NumericEnum.Byte ? 128 : format.texture === NumericEnum.Short ? 32768 : 1;
            x = format.hasTexture ? (Number.isFinite(u) ? u / scale : 0) : texture.carriedTexcoord[0];
            y = format.hasTexture ? (Number.isFinite(v) ? v / scale : 0) : texture.carriedTexcoord[1];
            z = 0;
        } else if (mode !== TextureProjectionMapMode.GU_POSITION) {
            const normal = format.hasNormal ? this.normal : texture.carriedNormal;
            if (format.hasNormal) readVertexNormal(normal, data, offset, format, bones);
            const magnitude = mode === TextureProjectionMapMode.GU_NORMALIZED_NORMAL ? Math.hypot(normal[0], normal[1], normal[2]) || 1 : 1;
            const scale = (format.reversedNormal ? -1 : 1) / magnitude;
            x = normal[0] * scale;
            y = normal[1] * scale;
            z = normal[2] * scale;
        }
        const matrix = texture.state.matrix;
        for (let i = 0; i < 3; i++) out[i] = matrix[i] * x + matrix[i + 3] * y + matrix[i + 6] * z + matrix[i + 9];
    }

    private writeSource(offset: number, stride: number, normal?: Float32Array) {
        // The second endpoint supplies the rectangle's depth and lighting inputs.
        const source = this.second.subarray(3);
        for (let vertex = 0; vertex < 4; vertex++, offset += stride) {
            this.vertices.set(source, offset + 7);
            if (normal) this.vertices.set(normal, offset + 10);
        }
    }

    private writeCorner(offset: number, x: number, y: number, z: number, u: number, v: number, q: number, color: number) {
        this.vertices[offset] = x;
        this.vertices[offset + 1] = y;
        this.vertices[offset + 2] = z;
        this.vertices[offset + 3] = u;
        this.vertices[offset + 4] = v;
        this.vertices[offset + 5] = q;
        this.colors[offset + 6] = color;
    }
}

function alignSpriteSpan(output: Float32Array, first: number, second: number, scale: number, center: number,
                         offset: number, startBias: number) {
    const a = Math.floor((addViewportCenter(truncateFloat24(first) * scale, center) - offset) * 16);
    const b = Math.floor((addViewportCenter(truncateFloat24(second) * scale, center) - offset) * 16);
    if (!scale || a === b) {
        output[0] = output[1] = first;
        output[2] = 0;
        output[3] = 1;
        return;
    }
    const start = Math.floor((a + (a < b ? startBias : 7)) / 16);
    const end = Math.floor((b + (a < b ? 7 : startBias)) / 16);
    output[0] = (start + offset - center) / scale;
    output[1] = (end + offset - center) / scale;
    output[2] = (16 * start - a) / (b - a);
    output[3] = (16 * end - a) / (b - a);
}
