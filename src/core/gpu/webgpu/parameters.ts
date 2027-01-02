import {mat4} from "../../../global/math";
import {WrapMode} from '../gpu_state';

// The CPU and both shader stages share this layout. Each field starts at a
// 16-byte boundary, including the individual mip levels and light vectors.
const layout = {
    mvp: 'mat4x4f', world: 'mat4x4f', view: 'mat4x4f', texMatrix: 'mat4x4f',
    globalAmbient: 'vec4f', ambient: 'vec4f', diffuse: 'vec4f', specular: 'vec4f', emissive: 'vec4f',
    lighting: 'vec4i', shade: 'vec4i', carriedNormal: 'vec4f', carriedUV: 'vec4f',
    fogColor: 'vec4f', fog: 'vec4f',
    geometry: 'vec4u', offsets: 'vec4u', formats: 'vec4u', weights: 'vec4u',
    viewport: 'vec4f', screen: 'vec4f', pixel: 'vec4f', bias: 'vec4f', depth: 'vec4f',
    colorBase: 'vec4i', colorDx: 'vec4i', colorDy: 'vec4i',
    textureBase: 'vec4i', textureDx: 'vec4i', textureDy: 'vec4i', textureScale: 'vec4f',
    edgeBase: 'vec4i', edgeX: 'vec4i', edgeY: 'vec4i',
    vertexIds: 'vec4u', vertexX: 'vec4f', vertexY: 'vec4f', expansion: 'vec4f',
    textureMode: 'vec4i', textureEnv: 'vec4i', filterMode: 'vec4i', mip: 'vec4i',
    textureBounds: 'vec4i',
    mipRects: 'array<vec4i, 8>', mipScales: 'array<vec4f, 8>',
    blend: 'vec4i', fixSource: 'vec4i', fixDest: 'vec4i', writeMask: 'vec4i',
    dither: 'vec4i', alphaTest: 'vec4i', colorTest: 'vec4i', framebuffer: 'vec4i',
    lights: 'array<Light, 4>', bones: 'array<mat4x4f, 8>',
} as const;

type Field = keyof typeof layout;
const offsets = {} as Record<Field, number>;
let size = 0;
for (const name of Object.keys(layout) as Field[]) {
    offsets[name] = size;
    const type = layout[name];
    const count = Number(/, (\d+)>/.exec(type)?.[1] ?? 1);
    size += count * (type.includes('mat4') ? 16 : type.includes('Light') ? 24 : 4);
}

export const parameterStruct = `
struct Light {
    position: vec4f, spotDirection: vec4f, attenuation: vec4f,
    ambient: vec4f, diffuse: vec4f, specular: vec4f,
}
struct Draw {
    ${Object.entries(layout).map(([field, type]) => field + ': ' + type + ',').join('\n    ')}
}`;

export class DrawParameters {
    readonly words = new Uint32Array(size);
    private readonly lightWords = Array.from({length: 5}, (_, count) =>
        this.words.subarray(0, offsets.lights + count * ((offsets.bones - offsets.lights) / 4)));
    private floats = new Float32Array(this.words.buffer);

    get effects() { return this.words[offsets.geometry + 3]; }

    linearMeshSampling() {
        const {words} = this;
        const filter = offsets.filterMode, bias = offsets.bias;
        if (words[filter] !== 1 || words[filter + 1] !== 1 ||
            ((words[bias + 2] | words[bias + 3]) & 0x7fffffff) !== 0) return 0;
        return words[offsets.mip] === 0 ? 1 : 2;
    }

    usesRepeatingXbrz4() {
        const {words} = this;
        const filter = offsets.filterMode;
        const linearRepeat = words[filter] === 1 && words[filter + 1] === 1 &&
            words[filter + 2] === 0 && words[filter + 3] === 0;
        if (!linearRepeat || words[offsets.mip] !== 0 || this.floats[offsets.mipScales + 3] !== 4) return false;
        const width = words[offsets.mipRects + 2], height = words[offsets.mipRects + 3];
        return width > 0 && height > 0 && !(width & (width - 1)) && !(height & (height - 1));
    }

    packedWords(lightingEffect: number, environmentEffect: number) {
        if (this.words[offsets.weights]) return this.words;
        const effects = this.effects;
        let lights = effects & lightingEffect ? this.words[offsets.lighting + 3] : 0;
        if (effects & environmentEffect) lights |= (1 << this.words[offsets.shade]) | (1 << this.words[offsets.shade + 1]);
        return this.lightWords[32 - Math.clz32(lights)];
    }

    int(name: Field, x: number, y = 0, z = 0, w = 0) {
        const i = offsets[name];
        this.words[i] = x;
        this.words[i + 1] = y;
        this.words[i + 2] = z;
        this.words[i + 3] = w;
    }

    float(name: Field, x: number, y = 0, z = 0, w = 0, index = 0) {
        const i = offsets[name] + index * 4;
        this.floats[i] = x;
        this.floats[i + 1] = y;
        this.floats[i + 2] = z;
        this.floats[i + 3] = w;
    }

    matrix(name: 'world' | 'view' | 'mvp' | 'texMatrix' | 'bones', values: Float32Array, index = 0) {
        const i = offsets[name] + index * 16;
        if (values.length === 16) this.floats.set(values, i);
        else mat4.from4x3(this.floats.subarray(i, i + 16), values);
    }

    setMipRects(rects: Int32Array) { this.words.set(rects, offsets.mipRects); }

    clampTextureRows(height: number) {
        const rows = offsets.mipRects + 3;
        if (this.words[rows] < height) return;
        this.words[rows] = height;
        this.words[offsets.filterMode + 3] = WrapMode.Clamp;
    }
}
