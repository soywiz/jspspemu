import {MathFloat} from '../../global/math';
import {ArrayBufferUtils} from '../../global/utils';
import {PixelConverter, PixelFormat} from '../pixelformat';
import {addViewportCenter, geDifferenceOfProducts} from './gpu_math';
import {GpuOpCodes as Op} from './gpu_opcodes';
import {rasterizeThroughLines, rasterizeThroughTriangles} from './gpu_patch_raster';
import {MorphVertexBuffer} from './gpu_morph';
import {ColorEnum, GpuState, NumericEnum, PrimitiveType, ShadingModelEnum, TextureMapMode, VertexInfo} from './gpu_state';
import {readVertexComponent} from './gpu_vertex';
import {vertexBounds} from './gpu_clipping';

const controlPointSize = 9; // XYZ, UV, RGBA
const maxPatchVertices = 65536;
// A road scene can reuse 750 distinct meshes (about 4.6 MiB) every frame.
// Evicting the first rows before the next list makes a sequential scan miss again.
const maxCacheBytes = 8 * 1024 * 1024;
const maxCachedPatches = 1024;
const positionGrid = Float64Array.from({length: 256}, (_, exponent) => 2 ** (exponent - 142));
const inversePositionGrid = Float64Array.from({length: 256}, (_, exponent) => 2 ** (142 - exponent));

interface PatchMesh {
    vertices: Uint8Array;
    elements: Uint16Array;
    primitive: PrimitiveType;
    vertexType: number;
    bounds?: Float32Array;
}

function patchParameter(step: number, divisions: number) {
    // The GE quantizes to 1/256, toward the middle from either end.
    return step * 2 <= divisions ? Math.floor(step * 256 / divisions) :
        256 - Math.floor((divisions - step) * 256 / divisions);
}

function lerpFixed(a: number, b: number, t: number) {
    return a + (((b - a) * t) >> 8);
}

function patchExponent(word: number) { return (word >>> 23) & 255; }

function lerpPosition(a: number, b: number, t: number, exponent: number) {
    if (t === 0) return a;
    if (t === 256) return b;
    // Both operands are truncated to a 16-bit grid at the larger exponent before each lerp.
    if (exponent === 0) return 0;
    const inverse = inversePositionGrid[exponent];
    return lerpFixed(Math.trunc(a * inverse), Math.trunc(b * inverse), t) * positionGrid[exponent];
}

interface PatchSample {
    start: number;
    uv: number;
    weights: readonly number[];
    endpoint?: 0 | 3;
}

function splineSamples(patches: number, divisions: number, edgeFlags: number) {
    const knot = (index: number) => {
        if ((edgeFlags & 1) && index < 0) return 0;
        if ((edgeFlags & 2) && index > patches) return patches;
        return index;
    };
    return Array.from({length: patches * divisions + 1}, (_, index): PatchSample => {
        const start = Math.min(patches - 1, Math.floor(index / divisions));
        const offset = patchParameter(index - start * divisions, divisions);
        const blend = (from: number, to: number) => {
            const left = knot(start + from), right = knot(start + to);
            const span = right - left;
            const distance = (start - left) * 256 + offset;
            if (!span) return 0;
            return distance * 2 <= span * 256 ? Math.floor(distance / span) : 256 - Math.floor((span * 256 - distance) / span);
        };
        // Each stage of the de Boor evaluation uses its own pair of knots.
        return {start, uv: start + offset / 256,
            weights: [blend(-2, 1), blend(-1, 2), blend(0, 3), blend(-1, 1), blend(0, 2), blend(0, 1)]};
    });
}

function bezierSamples(patches: number, divisions: number) {
    return Array.from({length: patches}, (_, patch) => Array.from({length: divisions + 1}, (_, step): PatchSample => {
        const weight = patchParameter(step, divisions);
        const endpoint = weight === 0 ? 0 : weight === 256 ? 3 : undefined;
        return {start: patch * 3, uv: patch + weight / 256, weights: [weight, weight, weight, weight, weight, weight], endpoint};
    }));
}

function cubicPosition(points: Float32Array, words: Uint32Array, start: number, stride: number,
                       {weights, endpoint}: PatchSample, middle?: Float32Array, offset = 0) {
    const first = start + stride, second = first + stride, last = second + stride;
    if (endpoint !== undefined) {
        if (middle) {
            middle[offset] = points[endpoint === 0 ? start : second];
            middle[offset + 1] = points[endpoint === 0 ? first : last];
        }
        return points[endpoint === 0 ? start : last];
    }
    // The control arrays already hold float32 values. Read their exponents
    // directly and round the generated samples at the same stages as the GE.
    const e0 = patchExponent(words[start]), e1 = patchExponent(words[first]);
    const e2 = patchExponent(words[second]), e3 = patchExponent(words[last]);
    const a = lerpPosition(points[start], points[first], weights[0], Math.max(e0, e1));
    const b = lerpPosition(points[first], points[second], weights[1], Math.max(e1, e2));
    const c = lerpPosition(points[second], points[last], weights[2], Math.max(e2, e3));
    const eb = patchExponent(MathFloat.reinterpretFloatAsInt(b));
    const left = lerpPosition(a, b, weights[3], Math.max(patchExponent(MathFloat.reinterpretFloatAsInt(a)), eb));
    const right = lerpPosition(b, c, weights[4], Math.max(eb, patchExponent(MathFloat.reinterpretFloatAsInt(c))));
    if (middle) {
        middle[offset] = left;
        middle[offset + 1] = right;
    }
    return lerpPosition(left, right, weights[5], Math.max(patchExponent(MathFloat.reinterpretFloatAsInt(left)),
        patchExponent(MathFloat.reinterpretFloatAsInt(right))));
}

function cubicColor(points: Float32Array, start: number, stride: number, {weights, endpoint}: PatchSample) {
    if (endpoint !== undefined) return points[start + endpoint * stride];
    const a = lerpFixed(points[start], points[start + stride], weights[0]);
    const b = lerpFixed(points[start + stride], points[start + 2 * stride], weights[1]);
    const c = lerpFixed(points[start + 2 * stride], points[start + 3 * stride], weights[2]);
    return lerpFixed(lerpFixed(a, b, weights[3]), lerpFixed(b, c, weights[4]), weights[5]);
}

function componentScale(type: NumericEnum) {
    return type === NumericEnum.Short ? 32768 : type === NumericEnum.Byte ? 128 : 1;
}

function readControlPoints(state: GpuState, source: VertexInfo, input: Uint8Array, points: Float32Array, count: number,
                           indices: Uint8Array | Uint16Array | undefined) {
    const view = new DataView(input.buffer, input.byteOffset, input.byteLength);
    points.fill(0);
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
}

export class PatchBuffer {
    private morph?: MorphVertexBuffer;
    private pixels = new Uint8Array(0);
    private pixelIndices?: Uint16Array;
    private controlPoints = new Float32Array(0);
    private controlWords = new Uint32Array(0);
    private controlBytes = new Uint8Array(0);
    private readonly meshes = new Map<string, {controls: Uint8Array, mesh: PatchMesh, size: number}>();
    private cachedBytes = 0;

    private remember(key: string, controls: Uint8Array, mesh: PatchMesh) {
        const size = controls.byteLength + mesh.vertices.byteLength + mesh.elements.byteLength + (mesh.bounds?.byteLength ?? 0);
        if (size > maxCacheBytes) return;
        const previous = this.meshes.get(key);
        if (previous) {
            this.cachedBytes -= previous.size;
            this.meshes.delete(key);
        }
        while (this.cachedBytes + size > maxCacheBytes || this.meshes.size >= maxCachedPatches) {
            const oldest = this.meshes.keys().next().value!;
            this.cachedBytes -= this.meshes.get(oldest)!.size;
            this.meshes.delete(oldest);
        }
        // A mesh record must keep its controls after the next draw reuses the scratch buffer.
        this.meshes.set(key, {controls: controls.slice(), mesh, size});
        this.cachedBytes += size;
    }

    tessellate(state: GpuState, source: VertexInfo, input: Uint8Array, uCount: number, vCount: number,
               indices?: Uint8Array | Uint16Array, spline?: {uEdges: number, vEdges: number}): PatchMesh {
        if (source.realMorphingVertexCount > 1) {
            this.morph ??= new MorphVertexBuffer();
            input = this.morph.blend(input, source, state);
            source = this.morph.format;
        }

        const patchesU = spline ? uCount - 3 : Math.floor((uCount - 1) / 3);
        const patchesV = spline ? vCount - 3 : Math.floor((vCount - 1) / 3);
        const gridCount = spline ? 1 : patchesU * patchesV;
        const columnsPerGrid = (divisions: number, patches: number) => (spline ? divisions * patches : divisions) + 1;
        let divU = Math.max(1, state.patch.divs);
        let divV = Math.max(1, state.patch.divt);
        while (gridCount * columnsPerGrid(divU, patchesU) * columnsPerGrid(divV, patchesV) > maxPatchVertices) {
            if (divU >= divV) divU--;
            else divV--;
        }
        const primitive = state.patch.primitive;
        const hasNormals = source.hasNormal || (!source.transform2D &&
            (state.lightning.enabled || state.texture.textureMapMode === TextureMapMode.GU_ENVIRONMENT_MAP));
        const color = source.colorSize ? ColorEnum.Color8888 : ColorEnum.Void;
        const normal = hasNormals ? NumericEnum.Float : NumericEnum.Void;
        const vertexType = (source.value & (1 << 23)) | NumericEnum.Float | (color << 2) | (normal << 5) | (NumericEnum.Float << 7);

        const rowStride = columnsPerGrid(divU, patchesU);
        const rows = columnsPerGrid(divV, patchesV);
        const columns = rowStride - 1;
        const strips = rows - 1;
        const indicesPerGrid = primitive === PrimitiveType.Lines ? (4 * columns + 2 * columns / divU) * strips : 6 * columns * strips;
        const controlCount = uCount * vCount;
        const componentsPerPatch = controlCount * controlPointSize;
        if (componentsPerPatch !== this.controlPoints.length) {
            const byteLength = componentsPerPatch * Float32Array.BYTES_PER_ELEMENT;
            const oldBuffer = this.controlPoints.buffer;
            const buffer = byteLength <= oldBuffer.byteLength ? oldBuffer : new ArrayBuffer(byteLength);
            this.controlPoints = new Float32Array(buffer, 0, componentsPerPatch);
            this.controlWords = new Uint32Array(buffer, 0, componentsPerPatch);
            this.controlBytes = new Uint8Array(buffer, 0, byteLength);
        }
        const points = this.controlPoints;
        readControlPoints(state, source, input, points, controlCount, indices);
        const facing = state.patchCullingState.faceFlag ? -1 : 1;
        // Projected patches are independent of the camera and texture bindings.
        // Compare the actual controls after indexing, morphing and skinning.
        // Through-mode rasterization below can depend on additional draw state.
        const controls = this.controlBytes;
        const key = source.transform2D ? undefined : [uCount, vCount, divU, divV, spline?.uEdges, spline?.vEdges,
            primitive, vertexType, source.hasTexture, facing, ArrayBufferUtils.hashWordCount(this.controlWords)].join();
        if (key) {
            const entry = this.meshes.get(key);
            if (entry && ArrayBufferUtils.equalBytes(entry.controls, controls)) return entry.mesh;
        }
        const format = new VertexInfo();
        format.texture = NumericEnum.Float;
        format.color = color;
        format.normal = normal;
        format.position = NumericEnum.Float;
        format.transform2D = source.transform2D;
        format.value = vertexType;
        format.updateSizeAndPositions();
        const vertices = new Uint8Array(gridCount * rowStride * rows * format.size);
        const elements = new Uint16Array(gridCount * indicesPerGrid);
        const output = new DataView(vertices.buffer);
        const gridsU = spline ? [splineSamples(patchesU, divU, spline.uEdges)] : bezierSamples(patchesU, divU);
        const gridsV = spline ? [splineSamples(patchesV, divV, spline.vEdges)] : bezierSamples(patchesV, divV);
        const intermediate = new Float32Array(uCount * controlPointSize);
        const intermediateWords = new Uint32Array(intermediate.buffer);
        const controlWords = this.controlWords;
        const columnTangents = hasNormals ? new Float32Array(uCount * 3 * 2) : undefined;
        const tangentWords = columnTangents && new Uint32Array(columnTangents.buffer);
        const rowTangents = hasNormals ? new Float32Array(3 * 2) : undefined;
        const tangentU = new Float32Array(3), tangentV = new Float32Array(3);
        const positionComponents = source.hasTexture ? 5 : 3;
        const controlColumnStride = uCount * controlPointSize;
        let vertex = 0, index = 0;
        for (const parametersU of gridsU) {
            const firstColumn = parametersU[0].start;
            const endColumn = parametersU[parametersU.length - 1].start + 4;
            for (const parametersV of gridsV) {
                const firstVertex = vertex;
                for (const v of parametersV) {
                    // The GE evaluates the control columns along V before interpolating each row along U.
                    const start = v.start * controlColumnStride;
                    for (let col = firstColumn; col < endColumn; col++) {
                        for (let component = 0; component < positionComponents; component++) {
                            const point = col * controlPointSize + component;
                            intermediate[point] = cubicPosition(points, controlWords, start + point, controlColumnStride, v,
                                component < 3 ? columnTangents : undefined, (col * 3 + component) * 2);
                        }
                        if (source.colorSize) {
                            for (let component = 5; component < controlPointSize; component++) {
                                const point = col * controlPointSize + component;
                                intermediate[point] = cubicColor(points, start + point, controlColumnStride, v);
                            }
                        }
                    }
                    for (const u of parametersU) {
                        const base = vertex++ * format.size;
                        const first = u.start * controlPointSize;
                        for (let axis = 0; axis < 3; axis++) {
                            output.setFloat32(base + format.positionOffset + axis * 4,
                                cubicPosition(intermediate, intermediateWords, first + axis, controlPointSize, u, rowTangents, axis * 2), true);
                        }
                        for (let axis = 0; axis < 2; axis++) {
                            const uv = source.hasTexture
                                ? cubicPosition(intermediate, intermediateWords, first + 3 + axis, controlPointSize, u)
                                : axis === 0 ? u.uv : v.uv;
                            output.setFloat32(base + format.textureOffset + axis * 4, uv, true);
                        }
                        if (source.colorSize) {
                            for (let channel = 0; channel < 4; channel++) {
                                output.setUint8(base + format.colorOffset + channel,
                                    cubicColor(intermediate, first + 5 + channel, controlPointSize, u) >> 7);
                            }
                        }
                        if (columnTangents && rowTangents && tangentWords) {
                            for (let axis = 0; axis < 3; axis++) {
                                tangentU[axis] = addViewportCenter(rowTangents[axis * 2 + 1], -rowTangents[axis * 2]);
                                const control = u.start * 6 + axis * 2;
                                tangentV[axis] = addViewportCenter(cubicPosition(columnTangents, tangentWords, control + 1, 6, u),
                                    -cubicPosition(columnTangents, tangentWords, control, 6, u));
                            }
                            for (let axis = 0; axis < 3; axis++) {
                                const a = (axis + 1) % 3, b = (axis + 2) % 3;
                                output.setFloat32(base + format.normalOffset + axis * 4,
                                    facing * geDifferenceOfProducts(tangentU[a], tangentV[b], tangentU[b], tangentV[a]), true);
                            }
                        }
                    }
                }
                for (let y = 0; y < strips; y++) {
                    for (let x = 0; x < columns; x++) {
                        const topLeft = firstVertex + y * rowStride + x;
                        const bottomLeft = topLeft + rowStride;
                        const topRight = topLeft + 1, bottomRight = bottomLeft + 1;
                        elements[index++] = topLeft;
                        elements[index++] = bottomLeft;
                        if (primitive === PrimitiveType.Lines) {
                            elements[index++] = bottomLeft;
                            elements[index++] = topRight;
                            if ((x + 1) % divU === 0) {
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
        // Submit generated pixels as points for through-mode patches that need no per-primitive framebuffer copy.
        const framebufferFeedback = state.blending.enabled ? state.dithering.enabled || state.drawPixelFormat === PixelFormat.RGBA_5650 :
            (state.data[Op.PMSKC] & 0xffffff) !== 0 || (state.logicOp.enabled && (state.data[Op.LOP] & 15) !== 3);
        if (primitive !== PrimitiveType.Points && format.transform2D && format.colorSize && !state.isTextured &&
            !state.clearing && !framebufferFeedback && !state.stencil.enabled && (!state.culling.enabled || primitive === PrimitiveType.Lines)) {
            if (this.pixels.length < maxPatchVertices * format.size) this.pixels = new Uint8Array(maxPatchVertices * format.size);
            const rasterize = primitive === PrimitiveType.Lines ? rasterizeThroughLines : rasterizeThroughTriangles;
            const pixels = rasterize(vertices, elements, format, state.shadeModel !== ShadingModelEnum.Flat, this.pixels);
            if (pixels?.length) {
                const last = elements[elements.length - 1] * format.size;
                const dest = pixels.length - format.size;
                // Preserve the last vertex's texture coordinates and normal for a later draw that omits them.
                for (const [offset, size] of [[format.textureOffset, 2 * format.textureSize], [format.normalOffset, 3 * format.normalSize]]) {
                    pixels.set(vertices.subarray(last + offset, last + offset + size), dest + offset);
                }
                this.pixelIndices ??= Uint16Array.from({length: maxPatchVertices}, (_, index) => index);
                const points = this.pixelIndices.subarray(0, pixels.length / format.size);
                return {vertices: pixels, elements: points, primitive: PrimitiveType.Points, vertexType: format.value};
            }
        }
        // Bound the actual quantized geometry once, independently of the camera.
        const bounds = key && primitive === PrimitiveType.Triangles ? vertexBounds(format, vertices, maxPatchVertices) : undefined;
        const mesh = {vertices, elements, primitive, vertexType: format.value, bounds};
        if (key) this.remember(key, controls, mesh);
        return mesh;
    }
}
