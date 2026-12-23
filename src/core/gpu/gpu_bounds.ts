import {mat4} from '../../global/math';
import {GpuOpCodes as Op} from './gpu_opcodes';
import {GpuState, NumericEnum, VertexInfo} from './gpu_state';
import {readVertexComponent, skinVertex} from './gpu_vertex';

export class GpuBoundingBox {
    private readonly clip = mat4.create();
    private readonly viewProjection = mat4.create();
    private readonly model = mat4.create();
    private readonly view = mat4.create();
    private readonly position = new Float32Array(3);
    private readonly lastProjection = new Float32Array(16);
    private readonly lastView = new Float32Array(12);
    private readonly lastWorld = new Float32Array(12);
    private matricesValid = false;

    isVisible(state: GpuState, format: VertexInfo, vertices: DataView, count: number,
              indices?: Uint8Array | Uint16Array) {
        const offsetX = (state.data[Op.OFFSETX] & 0xFFFF) >> 4;
        const offsetY = (state.data[Op.OFFSETY] & 0xFFFF) >> 4;
        const left = offsetX + Math.max(state.region.x1, state.clipPlane.left) - 1;
        const right = offsetX + Math.min(state.region.x2, state.clipPlane.right) + 1;
        const top = offsetY + Math.max(state.region.y1, state.clipPlane.top) - 1;
        const bottom = offsetY + Math.min(state.region.y2, state.clipPlane.bottom) + 1;
        if (left < 1 || top < 1 || right >= 4096 || bottom >= 4096 || !format.hasPosition) return true;

        this.updateMatrices(state);

        const stride = format.size * format.realMorphingVertexCount;
        // Above 256 vertices the GE tests a window of the submitted sequence.
        const start = Math.max(0, count - 512);
        const tested = count <= 256 ? count : count <= 512 ? count - 256 : 256;
        const planeMask = (state.data[Op.CLIPENABLE] & 1) !== 0 ? 63 : 15;
        const matrix = this.clip;
        const {x: centerX, y: centerY, width, height} = state.viewport;
        const plain = format.realMorphingVertexCount === 1 && !format.hasWeight;
        const positionOffset = format.positionOffset, componentSize = format.positionSize;
        const type = format.position;
        const scale = type === NumericEnum.Byte ? 1/128 : type === NumericEnum.Short ? 1/32768 : 1;
        let visiblePlanes = 0;
        for (let index = start; index < start + tested; index++) {
            const base = (indices ? indices[index] : index) * stride;
            if (base + stride > vertices.byteLength) return true;
            let x: number, y: number, z: number;
            if (plain) {
                const offset = base + positionOffset;
                x = readVertexComponent(vertices, offset, type) * scale;
                y = readVertexComponent(vertices, offset + componentSize, type) * scale;
                z = readVertexComponent(vertices, offset + componentSize * 2, type) * scale;
            } else {
                this.readPosition(state, format, vertices, base);
                x = this.position[0];
                y = this.position[1];
                z = this.position[2];
            }
            const w = matrix[3] * x + matrix[7] * y + matrix[11] * z + matrix[15];
            const clipX = matrix[0] * x + matrix[4] * y + matrix[8] * z + matrix[12];
            const clipY = matrix[1] * x + matrix[5] * y + matrix[9] * z + matrix[13];
            const clipZ = matrix[2] * x + matrix[6] * y + matrix[10] * z + matrix[14];
            const screenX = clipX * width + centerX * w;
            const screenY = clipY * height + centerY * w;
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

    private updateMatrices(state: GpuState) {
        const {projectionMatrix, viewMatrix, worldMatrix} = state;
        const cameraChanged = !this.matricesValid || !equalMatrix(projectionMatrix, this.lastProjection) ||
            !equalMatrix(viewMatrix, this.lastView);
        const worldChanged = !this.matricesValid || !equalMatrix(worldMatrix, this.lastWorld);
        if (cameraChanged) {
            this.lastProjection.set(projectionMatrix);
            this.lastView.set(viewMatrix);
            mat4.from4x3(this.view, viewMatrix);
            mat4.multiply(this.viewProjection, projectionMatrix, this.view);
        }
        if (worldChanged) {
            this.lastWorld.set(worldMatrix);
            mat4.from4x3(this.model, worldMatrix);
        }
        if (cameraChanged || worldChanged) mat4.multiply(this.clip, this.viewProjection, this.model);
        this.matricesValid = true;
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
        skinVertex(position, vertices, base, format, state.skinning.boneMatrices, x, y, z, 1);
    }
}

function equalMatrix(a: Float32Array, b: Float32Array) {
    for (let i = 0; i < b.length; i++) if (a[i] !== b[i]) return false;
    return true;
}
