import {MathFloat} from '../../global/math';
import {GpuOpCodes as Op} from './gpu_opcodes';
import {ColorEnum, GpuState, LightModelEnum, NumericEnum, PrimitiveType} from './gpu_state';

export const immediateVertexType = (1 << 23) | (NumericEnum.Float << 7) | (ColorEnum.Color8888 << 2) | NumericEnum.Float;
export const immediateColorFogOffset = 24;
export const immediateVertexStride = immediateColorFogOffset + 4;

export const enum ImmediateFlags {
    Antialias = 1 << 11,
    Gouraud = 1 << 18,
    Cull = 1 << 19,
    CullFace = 1 << 20,
    Texture = 1 << 21,
    Fog = 1 << 22,
    Dither = 1 << 23,
}

interface ImmediateVertex {
    x: number;
    y: number;
    z: number;
    u: number;
    v: number;
    color: number;
    secondary: number;
    fog: number;
}

type ColorComponents = [number, number, number, number];

export interface ImmediateColorPlane {
    base: ColorComponents;
    dx: ColorComponents;
    dy: ColorComponents;
}

export function geColorPlane(vertices: readonly Pick<ImmediateVertex, 'x' | 'y' | 'color'>[]): ImmediateColorPlane | undefined {
    const points = vertices.map(({x, y, color}) => ({x: x * 16, y: y * 16, color}));
    const [a, b, c] = points;
    const bx = b.x - a.x, by = b.y - a.y;
    const cx = c.x - a.x, cy = c.y - a.y;
    const determinant = bx * cy - cx * by;
    if (!determinant) return;
    const [top, middle, bottom] = points.slice().sort((left, right) => left.y - right.y || left.x - right.x);
    const edge = (bottom.x - top.x) * (middle.y - top.y) - (bottom.y - top.y) * (middle.x - top.x);
    const rightEdge = edge > 0 && top.y < middle.y && middle.y < bottom.y;
    const [anchor] = points.slice().sort((left, right) => (rightEdge ? right.x - left.x : left.x - right.x) || left.y - right.y);
    const base: ColorComponents = [0, 0, 0, 0];
    const dx: ColorComponents = [0, 0, 0, 0];
    const dy: ColorComponents = [0, 0, 0, 0];
    for (let channel = 0; channel < 4; channel++) {
        const byte = (vertex: typeof a) => (vertex.color >>> (channel * 8)) & 0xff;
        const ba = byte(b) - byte(a), ca = byte(c) - byte(a);
        // The GE steps a fixed-point plane in subpixels and floors its color at each pixel.
        dx[channel] = Math.floor((ba * cy - ca * by) * 16384 / determinant);
        dy[channel] = Math.floor((ca * bx - ba * cx) * 16384 / determinant);
        base[channel] = byte(anchor) * 16384 - dx[channel] * anchor.x - dy[channel] * anchor.y;
        if (Math.abs(base[channel]) + 480 * 16 * Math.abs(dx[channel]) + 272 * 16 * Math.abs(dy[channel]) >= 0x80000000) return;
    }
    return {base, dx, dy};
}

export class ImmediateVertices {
    private type = PrimitiveType.KeepPrevious;
    private flags = 0;
    private count = 0;
    private readonly vertices: ImmediateVertex[] = [];
    private readonly packed = new Uint8Array(immediateVertexStride * 4);
    private readonly data = new DataView(this.packed.buffer);

    reset(type = PrimitiveType.KeepPrevious) {
        this.type = type;
        this.vertices.length = this.count = 0;
    }

    add(state: GpuState, parameter: number) {
        const type = (parameter >>> 8) & 7;
        if (type !== PrimitiveType.KeepPrevious) {
            this.reset(type);
            this.flags = parameter;
        }
        if (this.type === PrimitiveType.KeepPrevious) return;

        const data = state.data;
        const through = (data[Op.VERTEXTYPE] & (1 << 23)) !== 0;
        const color = data[Op.VCV] | (parameter << 24);
        const x = (data[Op.VSCX] & 0xffff) / 16 - (through ? 2048 : state.offset.x);
        const y = (data[Op.VSCY] & 0xffff) / 16 - (through ? 2048 : state.offset.y);
        const z = data[Op.VSCZ] & 0xffff;
        if (this.type === PrimitiveType.Points && x === 0 && y === 0 && z === 0 && !color) return;
        const texture = state.texture.mipmaps[0];
        this.vertices.push({
            x, y, z, color,
            u: MathFloat.reinterpretIntAsFloat(data[Op.VTCS] << 8) * texture.textureWidth,
            v: MathFloat.reinterpretIntAsFloat(data[Op.VTCT] << 8) * texture.textureHeight,
            secondary: !through && state.lightning.lightModel === LightModelEnum.SeparateSpecularColor ? data[Op.VSCV] : 0,
            fog: through ? 255 : data[Op.VFC] & 0xff,
        });
        this.count++;

        const flags = through ? this.flags & ~ImmediateFlags.Fog : this.flags;
        switch (this.type) {
            case PrimitiveType.Points:
                return this.pack(this.vertices.splice(0), PrimitiveType.Points, flags);
            case PrimitiveType.Lines:
                if (this.vertices.length === 2) return this.pack(this.vertices.splice(0), PrimitiveType.Lines, flags);
                break;
            case PrimitiveType.LineStrip:
                if (this.vertices.length === 2) {
                    const line = this.pack(this.vertices, PrimitiveType.Lines, flags);
                    this.vertices.shift();
                    return line;
                }
                break;
            case PrimitiveType.Triangles:
                if (this.vertices.length === 3) return this.pack(this.vertices.splice(0), PrimitiveType.Triangles, flags);
                break;
            case PrimitiveType.TriangleStrip:
            case PrimitiveType.TriangleFan:
                if (this.vertices.length === 3) {
                    const strip = this.type === PrimitiveType.TriangleStrip;
                    const [first, second, last] = this.vertices;
                    const triangle = strip && !(this.count & 1) ? [second, first, last] : this.vertices;
                    const draw = this.pack(triangle, PrimitiveType.Triangles, flags);
                    this.vertices.splice(strip ? 0 : 1, 1);
                    return draw;
                }
                break;
            case PrimitiveType.Sprites:
                if (this.vertices.length === 2) {
                    const [first, last] = this.vertices.splice(0);
                    const flipU = (last.x - first.x) * (last.y - first.y) < 0;
                    const corners = [
                        {...last, x: first.x, y: first.y, u: first.u, v: first.v},
                        last,
                        {...last, y: first.y, u: flipU ? first.u : last.u, v: first.v},
                        {...last, x: first.x, u: flipU ? last.u : first.u},
                    ];
                    return this.pack(corners, PrimitiveType.Sprites, flags);
                }
                break;
        }
    }

    private pack(vertices: ImmediateVertex[], primitive: PrimitiveType, flags: number) {
        vertices.forEach((vertex, index) => {
            const offset = index * immediateVertexStride;
            this.data.setFloat32(offset, vertex.u, true);
            this.data.setFloat32(offset + 4, vertex.v, true);
            this.data.setUint32(offset + 8, vertex.color, true);
            this.data.setFloat32(offset + 12, vertex.x, true);
            this.data.setFloat32(offset + 16, vertex.y, true);
            this.data.setFloat32(offset + 20, vertex.z, true);
            this.data.setUint32(offset + immediateColorFogOffset, vertex.secondary | (vertex.fog << 24), true);
        });
        const colorPlane = primitive === PrimitiveType.Triangles && (flags & ImmediateFlags.Gouraud)
            ? geColorPlane(vertices) : undefined;
        return {bytes: this.packed.subarray(0, vertices.length * immediateVertexStride), count: vertices.length, primitive, flags, colorPlane};
    }
}
