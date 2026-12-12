import {NumericEnum, VertexInfo, ViewPort} from './gpu_state';

function readComponent(data: DataView, offset: number, type: NumericEnum, unsigned = false) {
    switch (type) {
        case NumericEnum.Byte: return unsigned ? data.getUint8(offset) : data.getInt8(offset);
        case NumericEnum.Short: return unsigned ? data.getUint16(offset, true) : data.getInt16(offset, true);
        case NumericEnum.Float: return data.getFloat32(offset, true);
        default: return 0;
    }
}

// Interleaved XYZ, UV, and packed color for WebGL. Each rectangle has the
// same corner order as OptimizedDrawBuffer.addVerticesIndicesSprite.
export class ProjectedSpriteBuffer {
    static readonly positionOffset = 0;
    static readonly textureOffset = 12;
    static readonly colorOffset = 20;
    static readonly stride = 24;
    private vertices = new Float32Array(0);
    private colors = new Uint32Array(this.vertices.buffer);
    private first = new Float32Array(3);
    private second = new Float32Array(3);

    expand(input: Uint8Array, format: VertexInfo, matrix: Float32Array,
           viewport: Pick<ViewPort, 'width' | 'height'>, bones?: Float32Array[]) {
        const data = new DataView(input.buffer, input.byteOffset, input.byteLength);
        const pairSize = 2 * format.size;
        const wordsPerVertex = ProjectedSpriteBuffer.stride / Float32Array.BYTES_PER_ELEMENT;
        const wordsPerSprite = 4 * wordsPerVertex;
        const length = pairSize ? Math.floor(input.byteLength / pairSize) * wordsPerSprite : 0;
        if (this.vertices.length < length) {
            this.vertices = new Float32Array(length);
            this.colors = new Uint32Array(this.vertices.buffer);
        }

        const positionScale = format.position === NumericEnum.Byte ? 127 :
            format.position === NumericEnum.Short ? 32767 : 1;
        const viewportDirection = Math.sign(viewport.width * viewport.height);
        const a = this.first;
        const b = this.second;
        for (let offset = 0, out = 0; out < length; offset += pairSize, out += wordsPerSprite) {
            const second = offset + format.size;
            if (!this.project(a, data, offset, format, matrix, positionScale, bones) ||
                !this.project(b, data, second, format, matrix, positionScale, bones)) {
                // Keep the index buffer valid while discarding rectangles behind the eye.
                this.vertices.fill(0, out, out + wordsPerSprite);
                continue;
            }

            const textureA = offset + format.textureOffset;
            const textureB = second + format.textureOffset;
            const uA = readComponent(data, textureA, format.texture, true);
            const vA = readComponent(data, textureA + format.textureSize, format.texture, true);
            const uB = readComponent(data, textureB, format.texture, true);
            const vB = readComponent(data, textureB + format.textureSize, format.texture, true);
            const colorOffset = second + format.colorOffset;
            const color = format.colorSize === 4 ? data.getUint32(colorOffset, true) :
                format.colorSize === 2 ? data.getUint16(colorOffset, true) : 0;
            // The GE swaps the mixed corners' UVs when the X and Y directions
            // oppose each other in PSP screen coordinates.
            const rotateUV = (b[0] - a[0]) * (b[1] - a[1]) * viewportDirection < 0;
            this.writeCorner(out, a[0], a[1], b[2], uA, vA, color);
            this.writeCorner(out + wordsPerVertex, b[0], b[1], b[2], uB, vB, color);
            this.writeCorner(out + 2 * wordsPerVertex, b[0], a[1], b[2], rotateUV ? uA : uB, rotateUV ? vB : vA, color);
            this.writeCorner(out + 3 * wordsPerVertex, a[0], b[1], b[2], rotateUV ? uB : uA, rotateUV ? vA : vB, color);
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
        return Number.isFinite(out[0]) && Number.isFinite(out[1]) && Number.isFinite(out[2]);
    }

    private writeCorner(offset: number, x: number, y: number, z: number, u: number, v: number, color: number) {
        this.vertices[offset] = x;
        this.vertices[offset + 1] = y;
        this.vertices[offset + 2] = z;
        this.vertices[offset + 3] = u;
        this.vertices[offset + 4] = v;
        this.colors[offset + 5] = color;
    }
}
