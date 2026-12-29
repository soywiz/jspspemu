import {PixelConverter, PixelFormat} from '../pixelformat';
import {ColorEnum, GpuState, NumericEnum, VertexInfo} from './gpu_state';
import {readVertexComponent} from './gpu_vertex';

const clampByte = (value: number) => Math.min(255, Math.max(0, value));

function selectedByteMorphOffset(source: VertexInfo, state: GpuState) {
    // A zero-weight target contributes exactly zero in this integer layout.
    if (source.realMorphingVertexCount !== 2 || source.transform2D || source.hasWeight ||
        source.texture !== NumericEnum.Byte || source.normal !== NumericEnum.Byte ||
        source.position !== NumericEnum.Byte || source.color !== ColorEnum.Color5650) return;
    const first = state.getMorphWeight(0), second = state.getMorphWeight(1);
    if (first === 1 && second === 0) return 0;
    if (first === 0 && second === 1) return source.size;
}

export class MorphVertexBuffer {
    readonly format = new VertexInfo();
    private vertices = new Uint8Array(0);
    private weights = new Float32Array(8);

    selectPackedTarget(input: Uint8Array, source: VertexInfo, state: GpuState) {
        const offset = selectedByteMorphOffset(source, state);
        const stride = source.size * 2;
        if (offset === undefined || input.byteLength % stride !== 0) return false;
        const format = this.format.copyFrom(source);
        // Each vertex still spans both records. Point into the selected record.
        format.size = stride;
        format.morphingVertexCount = 0;
        format.value &= ~(7 << 18);
        format.textureOffset += offset;
        format.normalOffset += offset;
        format.positionOffset += offset;
        format.colorOffset += offset;
        return true;
    }

    blend(input: Uint8Array, source: VertexInfo, state: GpuState) {
        const format = this.format.copyFrom(source);
        format.texture = source.hasTexture ? NumericEnum.Float : NumericEnum.Void;
        format.position = source.hasPosition ? NumericEnum.Float : NumericEnum.Void;
        format.normal = source.hasNormal ? NumericEnum.Float : NumericEnum.Void;
        format.color = source.colorSize ? ColorEnum.Color8888 : ColorEnum.Void;
        format.morphingVertexCount = 0;
        format.value = (source.value & ~0x1ff) | format.texture | (format.color << 2) |
            (format.normal << 5) | (format.position << 7);
        format.updateSizeAndPositions();

        const targets = source.realMorphingVertexCount;
        const inputStride = source.size * targets;
        const count = Math.floor(input.byteLength / inputStride);
        const length = count * format.size;
        if (this.vertices.byteLength < length) this.vertices = new Uint8Array(length);
        const from = new DataView(input.buffer, input.byteOffset, input.byteLength);
        const offset = selectedByteMorphOffset(source, state);
        if (offset !== undefined) return this.decodeByteTarget(input, from, source, count, offset);
        const weights = this.weights;
        for (let target = 0; target < targets; target++) weights[target] = state.getMorphWeight(target);

        const to = new DataView(this.vertices.buffer);
        const attributes = [
            {type: source.texture, offset: source.textureOffset, size: source.textureSize, out: format.textureOffset, count: source.textureComponents, unsigned: true, through: source.transform2D},
            {type: source.normal, offset: source.normalOffset, size: source.normalSize, out: format.normalOffset, count: 3, unsigned: false, through: false},
            {type: source.position, offset: source.positionOffset, size: source.positionSize, out: format.positionOffset, count: 3, unsigned: false, through: source.transform2D},
        ].filter(attribute => attribute.size !== 0);

        for (let vertex = 0; vertex < count; vertex++) {
            const start = vertex * inputStride;
            const output = vertex * format.size;
            // Bone weights are stored on the first target. Skinning follows morphing.
            const weightStart = start + source.weightOffset;
            this.vertices.set(input.subarray(weightStart, weightStart + source.weightSize * source.realWeightCount), output + format.weightOffset);

            for (const attr of attributes) {
                const scale = attr.type === NumericEnum.Byte ? 128 : attr.type === NumericEnum.Short ? 32768 : 1;
                for (let component = 0; component < attr.count; component++) {
                    const offset = start + attr.offset + component * attr.size;
                    let value = 0;
                    if (attr.through) {
                        value = readVertexComponent(from, offset, attr.type, attr.unsigned || component === 2);
                    } else {
                        for (let target = 0; target < targets; target++) {
                            value += weights[target] * readVertexComponent(from, offset + target * source.size, attr.type, attr.unsigned);
                        }
                        value /= scale;
                    }
                    to.setFloat32(output + attr.out + component * 4, value, true);
                }
            }

            if (source.colorSize) {
                let red = 0, green = 0, blue = 0, alpha = 0;
                for (let target = 0; target < targets; target++) {
                    const offset = start + target * source.size + source.colorOffset;
                    const packed = source.colorSize === 4 ? from.getUint32(offset, true) : from.getUint16(offset, true);
                    const rgba = PixelConverter.unpackToRGBA((source.color - ColorEnum.Color5650) as PixelFormat, packed);
                    const weight = weights[target];
                    red += weight * (rgba & 255);
                    green += weight * ((rgba >>> 8) & 255);
                    blue += weight * ((rgba >>> 16) & 255);
                    alpha += weight * (rgba >>> 24);
                }
                to.setUint32(output + format.colorOffset, clampByte(red) | (clampByte(green) << 8) |
                    (clampByte(blue) << 16) | (clampByte(source.color === ColorEnum.Color5650 ? 255 : alpha) << 24), true);
            }
        }
        return this.vertices.subarray(0, length);
    }

    private decodeByteTarget(input: Uint8Array, from: DataView, source: VertexInfo, count: number, start: number) {
        const format = this.format;
        const outputLength = count * format.size;
        const signed = new Int8Array(input.buffer, input.byteOffset, input.byteLength);
        const floats = new Float32Array(this.vertices.buffer, 0, outputLength / 4);
        const colors = new Uint32Array(this.vertices.buffer, 0, outputLength / 4);
        const inputStride = source.size * 2;
        const outputStride = format.size / 4;
        const textureOut = format.textureOffset / 4;
        const normalOut = format.normalOffset / 4;
        const positionOut = format.positionOffset / 4;
        const colorOut = format.colorOffset / 4;
        let out = 0;
        for (let vertex = 0; vertex < count; vertex++, start += inputStride, out += outputStride) {
            const texture = start + source.textureOffset;
            const normal = start + source.normalOffset;
            const position = start + source.positionOffset;
            floats[out + textureOut] = input[texture] / 128;
            floats[out + textureOut + 1] = input[texture + 1] / 128;
            floats[out + normalOut] = signed[normal] / 128;
            floats[out + normalOut + 1] = signed[normal + 1] / 128;
            floats[out + normalOut + 2] = signed[normal + 2] / 128;
            floats[out + positionOut] = signed[position] / 128;
            floats[out + positionOut + 1] = signed[position + 1] / 128;
            floats[out + positionOut + 2] = signed[position + 2] / 128;
            colors[out + colorOut] = PixelConverter.unpackToRGBA(PixelFormat.RGBA_5650, from.getUint16(start + source.colorOffset, true));
        }
        return this.vertices.subarray(0, outputLength);
    }
}
