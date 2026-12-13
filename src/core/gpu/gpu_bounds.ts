import {mat4} from '../../global/math';
import {GpuOpCodes as Op} from './gpu_opcodes';
import {GpuState, NumericEnum, VertexInfo} from './gpu_state';
import {readVertexComponent} from './gpu_vertex';

export class GpuBoundingBox {
    private readonly clip = mat4.create();
    private readonly model = mat4.create();
    private readonly view = mat4.create();
    private readonly position = new Float32Array(3);

    isVisible(state: GpuState, format: VertexInfo, vertices: DataView, count: number,
              indices?: Uint8Array | Uint16Array) {
        const offsetX = (state.data[Op.OFFSETX] & 0xFFFF) >> 4;
        const offsetY = (state.data[Op.OFFSETY] & 0xFFFF) >> 4;
        const left = offsetX + Math.max(state.region.x1, state.clipPlane.left) - 1;
        const right = offsetX + Math.min(state.region.x2, state.clipPlane.right) + 1;
        const top = offsetY + Math.max(state.region.y1, state.clipPlane.top) - 1;
        const bottom = offsetY + Math.min(state.region.y2, state.clipPlane.bottom) + 1;
        if (left < 1 || top < 1 || right >= 4096 || bottom >= 4096 || !format.hasPosition) return true;

        mat4.from4x3(this.model, state.worldMatrix);
        mat4.from4x3(this.view, state.viewMatrix);
        mat4.multiply(this.clip, state.projectionMatrix, this.view);
        mat4.multiply(this.clip, this.clip, this.model);

        const stride = format.size * format.realMorphingVertexCount;
        // Above 256 vertices the GE tests a window of the submitted sequence.
        const start = Math.max(0, count - 512);
        const tested = count <= 256 ? count : count <= 512 ? count - 256 : 256;
        const planeMask = (state.data[Op.CLIPENABLE] & 1) !== 0 ? 63 : 15;
        const matrix = this.clip;
        const viewport = state.viewport;
        let visiblePlanes = 0;
        for (let index = start; index < start + tested; index++) {
            const base = (indices ? indices[index] : index) * stride;
            if (base + stride > vertices.byteLength) return true;
            this.readPosition(state, format, vertices, base);
            const [x, y, z] = this.position;
            const w = matrix[3] * x + matrix[7] * y + matrix[11] * z + matrix[15];
            const clipX = matrix[0] * x + matrix[4] * y + matrix[8] * z + matrix[12];
            const clipY = matrix[1] * x + matrix[5] * y + matrix[9] * z + matrix[13];
            const clipZ = matrix[2] * x + matrix[6] * y + matrix[10] * z + matrix[14];
            const screenX = clipX * viewport.width + viewport.x * w;
            const screenY = clipY * viewport.height + viewport.y * w;
            if (screenX >= left * w) visiblePlanes |= 1;
            if (screenX <= right * w) visiblePlanes |= 2;
            if (screenY >= top * w) visiblePlanes |= 4;
            if (screenY <= bottom * w) visiblePlanes |= 8;
            if (clipZ >= -w) visiblePlanes |= 16;
            if (clipZ <= w) visiblePlanes |= 32;
            if ((visiblePlanes & planeMask) === planeMask) return true;
        }
        return false;
    }

    private readPosition(state: GpuState, format: VertexInfo, vertices: DataView, base: number) {
        const position = this.position;
        position.fill(0);
        const count = format.realMorphingVertexCount;
        const scale = format.position === NumericEnum.Byte ? 128 : format.position === NumericEnum.Short ? 32768 : 1;
        for (let target = 0; target < count; target++) {
            const offset = base + target * format.size + format.positionOffset;
            const weight = count === 1 ? 1 : state.getMorphWeight(target);
            for (let axis = 0; axis < 3; axis++) {
                position[axis] += readVertexComponent(vertices, offset + axis * format.positionSize, format.position) * weight / scale;
            }
        }
        if (!format.hasWeight) return;

        const [x, y, z] = position;
        position.fill(0);
        const weightScale = format.weight === NumericEnum.Byte ? 128 : format.weight === NumericEnum.Short ? 32768 : 1;
        for (let index = 0; index < format.realWeightCount; index++) {
            const weight = readVertexComponent(vertices, base + format.oneWeightOffset(index), format.weight, true) / weightScale;
            const bone = state.skinning.boneMatrices[index];
            for (let axis = 0; axis < 3; axis++) {
                position[axis] += weight * (bone[axis] * x + bone[axis + 3] * y + bone[axis + 6] * z + bone[axis + 9]);
            }
        }
    }
}
