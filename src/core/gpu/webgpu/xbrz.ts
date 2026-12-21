import {GPUTextureUsage} from './flags';

export type TextureScaling = 'off' | 'bicubic' | 'xbrz';

// xBRZ, using the corner weights and 2x reduction of PPSSPP's tex_{2,4}xbrz.csh.
// https://github.com/hrydgard/ppsspp/tree/cde820ca0632f70551369189e8f29146da5858c1/assets/shaders
// Each invocation reconstructs one 4x4 block. Rotate the axes around the
// source texel so all four corners share the same gradient and coverage code.
export const xbrzShader = /* wgsl */ `
override artwork: bool = false;
@group(0) @binding(0) var source: texture_2d<f32>;
@group(0) @binding(1) var result: texture_storage_2d<rgba8unorm, write>;

fn pixel(at: vec2i) -> vec4f {
    return textureLoad(source, clamp(at, vec2i(0), vec2i(textureDimensions(source)) - 1), 0);
}

fn distanceYCbCr(a: vec4f, b: vec4f) -> f32 {
    let d = a - b;
    let y = dot(d.rgb, vec3f(0.2627, 0.6780, 0.0593));
    let delta = vec3f(y, (d.b-y) * (0.5/0.9407), (d.r-y) * (0.5/0.7373));
    return sqrt(a.a * b.a * dot(delta, delta) + d.a * d.a);
}

fn similar(a: vec4f, b: vec4f) -> bool {
    return distanceYCbCr(a,b) < 30.0/255.0;
}

// Local axes point right and down. Compare the two possible continuations
// through the corner shared by E, F, H and I in a 3x3 neighbourhood A..I.
fn classify(at: vec2i, x: vec2i, y: vec2i, e: vec4f) -> i32 {
    let f = pixel(at+x);
    let h = pixel(at+y);
    if (all(e == f) || all(e == h)) { return 0; }
    let i = pixel(at+x+y);
    let along = distanceYCbCr(pixel(at+y-x),e) + distanceYCbCr(e,pixel(at+x-y)) +
        distanceYCbCr(pixel(at+2*y),i) + distanceYCbCr(i,pixel(at+2*x)) + 4.0*distanceYCbCr(f,h);
    let across = distanceYCbCr(pixel(at-x),h) + distanceYCbCr(h,pixel(at+x+2*y)) +
        distanceYCbCr(pixel(at-y),f) + distanceYCbCr(f,pixel(at+2*x+y)) + 4.0*distanceYCbCr(e,i);
    if (along >= across) { return 0; }
    return select(1, 2, along * 3.6 < across);
}

fn premultiply(c: vec4f) -> vec4f { return vec4f(c.rgb * c.a, c.a); }
fn store(at: vec2i, c: vec4f, center: vec4f) {
    // The launcher writes premultiplied pixels to a standalone canvas.
    if (artwork) { textureStore(result, at, c); return; }
    // The GE can draw RGB with alpha == 0. Keep the source color where
    // there is no coverage to unpremultiply, without mixing it into edges.
    let rgb = select(center.rgb, c.rgb / max(c.a, 0.000001), c.a > 0.0);
    textureStore(result, at, vec4f(rgb, c.a));
}

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id: vec3u) {
    let size = textureDimensions(source);
    if (any(id.xy >= size)) { return; }
    let at = vec2i(id.xy);
    let factor = i32(textureDimensions(result).x / size.x);
    let center = pixel(at);
    // Keep an unmodified native band for minification and sprite atlas edges.
    if (!artwork) { textureStore(result, at + vec2i(0, i32(size.y)*factor), center); }
    let axes = array(vec2i(1,0), vec2i(0,-1), vec2i(-1,0), vec2i(0,1));
    var kind: array<i32,4>;
    for (var k = 0; k < 4; k++) {
        kind[k] = classify(at, axes[k], axes[(k+3)&3], center);
    }
    var block: array<vec4f,16>;
    for (var j = 0; j < 16; j++) { block[j] = premultiply(center); }
    for (var k = 0; k < 4; k++) {
        if (kind[k] == 0) { continue; }
        let x = axes[k];
        let y = axes[(k+3)&3];
        let f = pixel(at+x);
        let h = pixel(at+y);
        let i = pixel(at+x+y);
        let g = pixel(at+y-x);
        let c = pixel(at+x-y);
        let line = kind[k] == 2 || !(
            (kind[(k+1)&3] != 0 && !similar(center,g)) ||
            (kind[(k+3)&3] != 0 && !similar(center,c)) ||
            (similar(g,h) && similar(h,i) && similar(i,f) && similar(f,c) && !similar(center,i)));
        let fg = distanceYCbCr(f,g);
        let hc = distanceYCbCr(h,c);
        let shallow = line && 2.2*fg <= hc && any(center != g) && any(pixel(at-x) != g);
        let steep = line && 2.2*hc <= fg && any(center != c) && any(pixel(at-y) != c);
        let ink = premultiply(select(h,f,distanceYCbCr(center,f) <= distanceYCbCr(center,h)));
        let dx = x.x + 4*x.y;
        let dy = y.x + 4*y.y;
        let p = (15 + 3*(dx+dy))/2;
        block[p] = mix(block[p], ink, select(0.6848532563,1.0,line));
        if (shallow || steep) {
            block[p-dx-dy] = mix(block[p-dx-dy], ink, select(0.25,1.0/3.0,shallow && steep));
        }
        let weight = select(0.08677704501, select(0.5,0.75,shallow || steep), line);
        block[p-dx] = mix(block[p-dx], ink, select(weight,1.0,shallow));
        block[p-dy] = mix(block[p-dy], ink, select(weight,1.0,steep));
        if (shallow) {
            block[p-2*dx] = mix(block[p-2*dx], ink, 0.75);
            block[p-3*dx] = mix(block[p-3*dx], ink, 0.25);
        }
        if (steep) {
            block[p-2*dy] = mix(block[p-2*dy], ink, 0.75);
            block[p-3*dy] = mix(block[p-3*dy], ink, 0.25);
        }
    }
    if (factor == 2) {
        for (var n = 0; n < 4; n++) {
            let j = 2*(n&1) + 8*(n>>1);
            store(at*2 + vec2i(n&1,n>>1), (block[j]+block[j+1]+block[j+4]+block[j+5])*0.25, center);
        }
    } else {
        for (var j = 0; j < 16; j++) { store(at*4 + vec2i(j&3,j>>2), block[j], center); }
    }
}
`;

export class XbrzScaler {
    private pipeline?: GPUComputePipeline;
    private encoder?: GPUCommandEncoder;
    private pass?: GPUComputePassEncoder;
    private readonly images = new Map<GPUTexture, {image: GPUTexture; view: GPUTextureView; frame: number}>();
    private bytes = 0;

    constructor(private device: GPUDevice, private retired: GPUTexture[]) {}

    invalidate(source: GPUTexture) {
        const entry = this.images.get(source);
        if (!entry) return;
        this.images.delete(source);
        this.bytes -= entry.image.width * entry.image.height * 4;
        this.retired.push(entry.image);
    }

    scale(source: GPUTexture, view: GPUTextureView, factor: number, frame: number) {
        const width = source.width * factor;
        const height = source.height * (factor + 1);
        const cached = this.images.get(source);
        if (cached?.image.width === width) {
            if (cached.frame !== frame) {
                this.images.delete(source);
                cached.frame = frame;
                this.images.set(source, cached);
            }
            return cached.view;
        }
        if (cached) this.invalidate(source);
        // A 512² page costs 20 MiB at 4× including the native rows. Keep
        // four such pages plus smaller textures across GE submissions.
        const budget = (factor === 4 ? 96 : 64) * 1024 * 1024;
        const bytes = width * height * 4;
        while (this.bytes + bytes > budget) {
            const oldest = this.images.entries().next().value;
            if (!oldest || oldest[1].frame === frame) return;
            this.invalidate(oldest[0]);
        }

        this.pipeline ??= this.device.createComputePipeline({layout: 'auto', compute: {
            module: this.device.createShaderModule({label: 'xBRZ', code: xbrzShader}), entryPoint: 'main',
        }});
        if (!this.pass) {
            this.encoder = this.device.createCommandEncoder();
            this.pass = this.encoder.beginComputePass();
            this.pass.setPipeline(this.pipeline);
        }
        const image = this.device.createTexture({size: [width, height], format: 'rgba8unorm',
            usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING});
        const scaled = image.createView();
        this.pass.setBindGroup(0, this.device.createBindGroup({layout: this.pipeline.getBindGroupLayout(0), entries: [
            {binding: 0, resource: view}, {binding: 1, resource: scaled},
        ]}));
        this.pass.dispatchWorkgroups(Math.ceil(source.width/8), Math.ceil(source.height/8));
        this.images.set(source, {image, view: scaled, frame});
        this.bytes += bytes;
        return scaled;
    }

    finish() {
        if (!this.pass) return;
        this.pass.end();
        this.pass = undefined;
        const commands = this.encoder!.finish();
        this.encoder = undefined;
        return commands;
    }

    dispose() {
        this.finish();
        for (const {image} of this.images.values()) image.destroy();
        this.images.clear();
        this.bytes = 0;
    }
}
