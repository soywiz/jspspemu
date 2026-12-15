import {MathFloat} from '../../global/math';
import {PixelConverter, PixelFormat} from '../pixelformat';
import {MorphVertexBuffer} from './gpu_morph';
import {ColorEnum, GpuState, NumericEnum, PrimitiveType, TextureMapMode, VertexInfo} from './gpu_state';
import {readVertexComponent} from './gpu_vertex';

const controlPointSize = 9; // XYZ, UV, RGBA
const maxPatchVertices = 65536;

function patchParameter(step: number, divisions: number) {
    // The GE quantizes to 1/256, toward the middle from either end.
    return step * 2 <= divisions ? Math.floor(step * 256 / divisions) :
        256 - Math.floor((divisions - step) * 256 / divisions);
}

function lerpFixed(a: number, b: number, t: number) {
    return a + (((b - a) * t) >> 8);
}

function lerpPosition(a: number, b: number, t: number) {
    if (t === 0) return a;
    if (t === 256) return b;
    // Both operands are truncated to a 16-bit grid at the larger exponent before each lerp.
    const exponent = Math.max((MathFloat.reinterpretFloatAsInt(a) >>> 23) & 255,
        (MathFloat.reinterpretFloatAsInt(b) >>> 23) & 255);
    if (exponent === 0) return 0;
    const grid = MathFloat.scalb(1, exponent - 142);
    return lerpFixed(Math.trunc(a / grid), Math.trunc(b / grid), t) * grid;
}

function cubic(points: Float32Array, start: number, stride: number, t: number,
               lerp: (a: number, b: number, t: number) => number, middle?: Float32Array, offset = 0) {
    const a = lerp(points[start], points[start + stride], t);
    const b = lerp(points[start + stride], points[start + 2 * stride], t);
    const c = lerp(points[start + 2 * stride], points[start + 3 * stride], t);
    const left = lerp(a, b, t);
    const right = lerp(b, c, t);
    if (middle) {
        middle[offset] = left;
        middle[offset + 1] = right;
    }
    return lerp(left, right, t);
}

function componentScale(type: NumericEnum) {
    return type === NumericEnum.Short ? 32768 : type === NumericEnum.Byte ? 128 : 1;
}

function readControlPoints(state: GpuState, source: VertexInfo, input: Uint8Array, count: number,
                           indices: Uint8Array | Uint16Array | undefined) {
    const view = new DataView(input.buffer, input.byteOffset, input.byteLength);
    const points = new Float32Array(count * controlPointSize);
    const positionScale = source.transform2D ? 1 : componentScale(source.position);
    const uvScale = source.transform2D && source.texture === NumericEnum.Short ? 1 : componentScale(source.texture);
    const weightScale = componentScale(source.weight);
    for (let vertex = 0; vertex < count; vertex++) {
        const from = (indices ? indices[vertex] : vertex) * source.size;
        const to = vertex * controlPointSize;
        const position = from + source.positionOffset;
        if (!(source.transform2D && source.position === NumericEnum.Byte)) {
            for (let axis = 0; axis < 3; axis++) {
                points[to + axis] = readVertexComponent(view, position + axis * source.positionSize,
                    source.position, source.transform2D && axis === 2) / positionScale;
            }
        }
        if (source.hasWeight && !source.transform2D) {
            const x = points[to], y = points[to + 1], z = points[to + 2];
            points.fill(0, to, to + 3);
            for (let weight = 0; weight < source.realWeightCount; weight++) {
                const factor = readVertexComponent(view, from + source.oneWeightOffset(weight),
                    source.weight, true) / weightScale;
                const bone = state.skinning.boneMatrices[weight];
                for (let axis = 0; axis < 3; axis++) {
                    points[to + axis] += factor * (x * bone[axis] + y * bone[axis + 3] + z * bone[axis + 6] + bone[axis + 9]);
                }
            }
        }
        if (source.hasTexture) {
            for (let axis = 0; axis < 2; axis++) {
                points[to + 3 + axis] = readVertexComponent(view, from + source.textureOffset + axis * source.textureSize,
                    source.texture, true) / uvScale;
            }
        }
        if (source.colorSize) {
            const offset = from + source.colorOffset;
            const packed = source.colorSize === 4 ? view.getUint32(offset, true) :
                PixelConverter.unpackToRGBA((source.color - ColorEnum.Color5650) as PixelFormat, view.getUint16(offset, true));
            for (let channel = 0; channel < 4; channel++) {
                points[to + 5 + channel] = (((packed >>> (channel * 8)) & 255) << 7) | 127;
            }
        }
    }
    return points;
}

export class BezierPatchBuffer {
    private morph?: MorphVertexBuffer;

    tessellate(state: GpuState, source: VertexInfo, input: Uint8Array, uCount: number, vCount: number,
               indices?: Uint8Array | Uint16Array) {
        if (source.realMorphingVertexCount > 1) {
            this.morph ??= new MorphVertexBuffer();
            input = this.morph.blend(input, source, state);
            source = this.morph.format;
        }

        const patchesU = Math.floor((uCount - 1) / 3);
        const patchesV = Math.floor((vCount - 1) / 3);
        const patchCount = patchesU * patchesV;
        let divU = Math.max(1, state.patch.divs);
        let divV = Math.max(1, state.patch.divt);
        while (patchCount * (divU + 1) * (divV + 1) > maxPatchVertices) {
            if (divU >= divV) divU--;
            else divV--;
        }
        const primitive = state.patch.primitive;
        const hasNormals = source.hasNormal || (!source.transform2D &&
            (state.lightning.enabled || state.texture.textureMapMode === TextureMapMode.GU_ENVIRONMENT_MAP));
        const format = new VertexInfo();
        format.texture = NumericEnum.Float;
        format.color = source.colorSize ? ColorEnum.Color8888 : ColorEnum.Void;
        format.normal = hasNormals ? NumericEnum.Float : NumericEnum.Void;
        format.position = NumericEnum.Float;
        format.transform2D = source.transform2D;
        format.value = (source.value & (1 << 23)) | format.texture | (format.color << 2) |
            (format.normal << 5) | (format.position << 7);
        format.updateSizeAndPositions();

        const verticesPerPatch = (divU + 1) * (divV + 1);
        const indicesPerPatch = primitive === PrimitiveType.Lines ? (4 * divU + 2) * divV : 6 * divU * divV;
        const vertices = new Uint8Array(patchCount * verticesPerPatch * format.size);
        const elements = new Uint16Array(patchCount * indicesPerPatch);
        const output = new DataView(vertices.buffer);
        const points = readControlPoints(state, source, input, uCount * vCount, indices);
        const parametersU = Array.from({length: divU + 1}, (_, step) => patchParameter(step, divU));
        const parametersV = Array.from({length: divV + 1}, (_, step) => patchParameter(step, divV));
        const columns = new Float32Array(4 * controlPointSize);
        const columnTangents = hasNormals ? new Float32Array(4 * 3 * 2) : undefined;
        const rowTangents = hasNormals ? new Float32Array(3 * 2) : undefined;
        const tangentU = new Float32Array(3), tangentV = new Float32Array(3);
        const facing = state.patchCullingState.faceFlag ? -1 : 1;
        const components = source.colorSize ? controlPointSize : 5;
        const rowStride = divU + 1;
        let vertex = 0, index = 0;
        for (let patchU = 0; patchU < patchesU; patchU++) {
            for (let patchV = 0; patchV < patchesV; patchV++) {
                const start = (patchV * 3 * uCount + patchU * 3) * controlPointSize;
                const firstVertex = vertex;
                for (const v of parametersV) {
                    // The GE evaluates the control columns along V before interpolating each row along U.
                    for (let col = 0; col < 4; col++) {
                        for (let component = 0; component < components; component++) {
                            const point = col * controlPointSize + component;
                            columns[point] = cubic(points, start + point, uCount * controlPointSize, v,
                                component < 5 ? lerpPosition : lerpFixed,
                                component < 3 ? columnTangents : undefined, (col * 3 + component) * 2);
                        }
                    }
                    for (const u of parametersU) {
                        const base = vertex++ * format.size;
                        for (let axis = 0; axis < 3; axis++) {
                            output.setFloat32(base + format.positionOffset + axis * 4,
                                cubic(columns, axis, controlPointSize, u, lerpPosition, rowTangents, axis * 2), true);
                        }
                        for (let axis = 0; axis < 2; axis++) {
                            const uv = source.hasTexture ? cubic(columns, 3 + axis, controlPointSize, u, lerpPosition) :
                                axis === 0 ? patchU + u / 256 : patchV + v / 256;
                            output.setFloat32(base + format.textureOffset + axis * 4, uv, true);
                        }
                        if (source.colorSize) {
                            for (let channel = 0; channel < 4; channel++) {
                                output.setUint8(base + format.colorOffset + channel,
                                    cubic(columns, 5 + channel, controlPointSize, u, lerpFixed) >> 7);
                            }
                        }
                        if (columnTangents && rowTangents) {
                            for (let axis = 0; axis < 3; axis++) {
                                tangentU[axis] = rowTangents[axis * 2 + 1] - rowTangents[axis * 2];
                                tangentV[axis] = cubic(columnTangents, axis * 2 + 1, 6, u, lerpPosition) -
                                    cubic(columnTangents, axis * 2, 6, u, lerpPosition);
                            }
                            for (let axis = 0; axis < 3; axis++) {
                                const a = (axis + 1) % 3, b = (axis + 2) % 3;
                                output.setFloat32(base + format.normalOffset + axis * 4,
                                    facing * (tangentU[a] * tangentV[b] - tangentU[b] * tangentV[a]), true);
                            }
                        }
                    }
                }
                for (let y = 0; y < divV; y++) {
                    for (let x = 0; x < divU; x++) {
                        const topLeft = firstVertex + y * rowStride + x;
                        const bottomLeft = topLeft + rowStride;
                        const topRight = topLeft + 1, bottomRight = bottomLeft + 1;
                        elements[index++] = topLeft;
                        elements[index++] = bottomLeft;
                        if (primitive === PrimitiveType.Lines) {
                            elements[index++] = bottomLeft;
                            elements[index++] = topRight;
                            if (x === divU - 1) {
                                elements[index++] = topRight;
                                elements[index++] = bottomRight;
                            }
                        } else {
                            elements[index++] = topRight;
                            elements[index++] = topRight;
                            elements[index++] = bottomLeft;
                            elements[index++] = bottomRight;
                        }
                    }
                }
            }
        }
        return {vertices, elements, primitive, vertexType: format.value};
    }
}
