import {GPUTextureUsage} from './flags';

// Search in PSP pixels so that increasing the render scale does not multiply the
// number of blocks or change the search radius. Each block spans 4 × 4 PSP pixels.
const motionShader = /* wgsl */ `
@group(0) @binding(0) var previous: texture_2d<f32>;
@group(0) @binding(1) var current: texture_2d<f32>;
@group(0) @binding(2) var linearSampler: sampler;
@group(0) @binding(3) var vectors: texture_2d<f32>;
const lcd = vec2f(480, 272);

@vertex fn corner(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
    return vec4f(f32((i << 1u) & 2u) * 2.0 - 1.0, f32(i & 2u) * 2.0 - 1.0, 0, 1);
}

fn before(uv: vec2f) -> vec3f { return textureSampleLevel(previous, linearSampler, uv, 0.0).rgb; }
fn after(uv: vec2f) -> vec3f { return textureSampleLevel(current, linearSampler, uv, 0.0).rgb; }

// Symmetric block matching estimates displacement from the midpoint to either frame.
fn cost(uv: vec2f, delta: vec2f) -> f32 {
    var error = 0.0;
    for (var y = -1; y <= 1; y++) {
        for (var x = -1; x <= 1; x++) {
            let at = uv + vec2f(f32(x), f32(y)) * 1.5 / lcd;
            let diff = before(at - delta / lcd) - after(at + delta / lcd);
            error += dot(diff, diff);
        }
    }
    return error / 27.0 + dot(delta, delta) * 0.00004;
}

@fragment fn estimate(@builtin(position) pos: vec4f) -> @location(0) vec4f {
    let uv = pos.xy * 4.0 / lcd;
    let stationary = cost(uv, vec2f(0));
    if (stationary < 0.0001) { return vec4f(0); }
    var score = stationary;
    var flow = vec2f(0);
    for (var step = 2.0; step >= 0.5; step *= 0.5) {
        let start = flow;
        let radius = select(1, 2, step == 2.0);
        for (var y = -radius; y <= radius; y++) {
            for (var x = -radius; x <= radius; x++) {
                let candidate = start + vec2f(f32(x), f32(y)) * step;
                let test = cost(uv, candidate);
                if (test < score) { score = test; flow = candidate; }
            }
        }
    }
    // Reject cuts and ambiguous matches. Prefer the actual image in those areas.
    let confidence = (1.0 - smoothstep(0.002, 0.03, score)) * smoothstep(0.15, 0.65, 1.0 - score / stationary);
    return vec4f(flow, confidence, 1);
}

@fragment fn midpoint(@builtin(position) pos: vec4f) -> @location(0) vec4f {
    let uv = pos.xy / vec2f(textureDimensions(current));
    let now = after(uv);
    let motion = textureSampleLevel(vectors, linearSampler, uv, 0.0).xyz;
    let offset = motion.xy / lcd;
    let a = before(uv - offset);
    let b = after(uv + offset);
    let residual = a - b;
    let confidence = motion.z * (1.0 - smoothstep(0.01, 0.15, dot(residual, residual)));
    return vec4f(mix(now, (a + b) * 0.5, confidence), 1);
}
`;

// Wait for two compatible intervals. A stall or a fast game breaks the sequence.
export class FrameCadence {
    private last?: number;
    private ready = false;

    next(now: number) {
        const interval = now - (this.last ?? now);
        const eligible = interval >= 24 && interval <= 45;
        const delay = eligible && this.ready ? interval * 0.5 : 0;
        this.last = now;
        this.ready = eligible;
        return delay;
    }

    reset() { this.last = undefined; this.ready = false; }
}

export class FrameInterpolator {
    private readonly history: GPUTexture[];
    private readonly vectors: GPUTexture;
    private readonly middle: GPUTexture;
    private readonly estimate: GPURenderPipeline;
    private readonly midpoint: GPURenderPipeline;
    private readonly groups: {estimate: GPUBindGroup; midpoint: GPUBindGroup}[];
    private readonly cadence = new FrameCadence();
    private index = 0;
    private timer?: ReturnType<typeof setTimeout>;

    constructor(private device: GPUDevice, readonly width: number, readonly height: number) {
        const module = device.createShaderModule({label: 'PSP block motion', code: motionShader});
        const pipeline = (entryPoint: string, format: GPUTextureFormat) => device.createRenderPipeline({
            label: entryPoint, layout: 'auto', vertex: {module, entryPoint: 'corner'},
            fragment: {module, entryPoint, targets: [{format}]}});
        this.estimate = pipeline('estimate', 'rgba16float');
        this.midpoint = pipeline('midpoint', 'rgba8unorm');
        const usage = GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT;
        this.vectors = device.createTexture({size: [120, 68], format: 'rgba16float', usage});
        this.middle = device.createTexture({size: [width, height], format: 'rgba8unorm', usage: usage | GPUTextureUsage.COPY_SRC});
        this.history = [0, 1].map(() => device.createTexture({size: [width, height], format: 'rgba8unorm',
            usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC | GPUTextureUsage.COPY_DST}));
        const sampler = device.createSampler({minFilter: 'linear', magFilter: 'linear'});
        this.groups = this.history.map((texture, i) => {
            const entries = [{binding: 0, resource: this.history[1 - i].createView()},
                {binding: 1, resource: texture.createView()}, {binding: 2, resource: sampler}];
            return {
                estimate: device.createBindGroup({layout: this.estimate.getBindGroupLayout(0), entries}),
                midpoint: device.createBindGroup({layout: this.midpoint.getBindGroupLayout(0),
                    entries: [...entries, {binding: 3, resource: this.vectors.createView()}]}),
            };
        });
    }

    private pass(encoder: GPUCommandEncoder, output: GPUTexture, pipeline: GPURenderPipeline, group: GPUBindGroup) {
        const pass = encoder.beginRenderPass({colorAttachments: [
            {view: output.createView(), loadOp: 'clear', storeOp: 'store'},
        ]});
        pass.setPipeline(pipeline);
        pass.setBindGroup(0, group);
        pass.draw(3);
        pass.end();
    }

    // Snapshot the GE image before the game reuses it. Present the midpoint now
    // and the unmodified snapshot half an interval later, unless already obsolete.
    push(encoder: GPUCommandEncoder, input: GPUTexture, now: number, present: (texture: GPUTexture) => void) {
        const delay = this.cadence.next(now);
        const late = this.timer !== undefined;
        if (late) this.cancel();
        this.index = 1 - this.index;
        const current = this.history[this.index];
        encoder.copyTextureToTexture({texture: input}, {texture: current}, [this.width, this.height]);
        if (!delay || late) return input;
        const groups = this.groups[this.index];
        this.pass(encoder, this.vectors, this.estimate, groups.estimate);
        this.pass(encoder, this.middle, this.midpoint, groups.midpoint);
        this.timer = setTimeout(() => {
            this.timer = undefined;
            present(current);
        }, delay);
        return this.middle;
    }

    private cancel() {
        if (this.timer !== undefined) clearTimeout(this.timer);
        this.timer = undefined;
    }

    reset() {
        this.cancel();
        this.cadence.reset();
    }

    dispose() {
        this.reset();
        this.history.forEach(texture => texture.destroy());
        this.vectors.destroy();
        this.middle.destroy();
    }
}
