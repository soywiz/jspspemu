// WebGPU port of Anime4K v3.2 Upscale CNN x2 (S), see weights.ts and LICENSE.
export const convolution = /* wgsl */ `
override premultiplyInput: bool = false;
struct Layer {
    kernels: array<mat4x4f, 18>,
    bias: vec4f,
}
@group(0) @binding(0) var source: texture_2d<f32>;
@group(0) @binding(1) var result: texture_storage_2d<rgba16float, write>;
@group(0) @binding(2) var<uniform> layer: Layer;

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id: vec3u) {
    let size = textureDimensions(source);
    if (any(id.xy >= size)) { return; }
    var sum = layer.bias;
    for (var i = 0; i < 9; i++) {
        let offset = vec2i(i / 3 - 1, i % 3 - 1);
        let at = clamp(vec2i(id.xy) + offset, vec2i(0), vec2i(size) - 1);
        var v = textureLoad(source, at, 0);
        if (premultiplyInput) { v = vec4f(v.rgb * v.a, v.a); }
        sum += layer.kernels[i] * max(v, vec4f(0)) + layer.kernels[i+9] * max(-v, vec4f(0));
    }
    textureStore(result, vec2i(id.xy), sum);
}
`;

export const depthToSpace = /* wgsl */ `
override gameTexture: bool = false;
@group(0) @binding(0) var source: texture_2d<f32>;
@group(0) @binding(1) var result: texture_storage_2d<rgba8unorm, write>;
@group(0) @binding(2) var residual: texture_2d<f32>;
@group(0) @binding(3) var linearSampler: sampler;

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id: vec3u) {
    let size = textureDimensions(source) * 2u;
    if (any(id.xy >= size)) { return; }
    let base = textureSampleLevel(source, linearSampler, (vec2f(id.xy) + 0.5) / vec2f(size), 0.0);
    // Each input texel predicts a 2x2 block of luma corrections. Keep the
    // interpolated coverage of transparent icons and PIC0 lettering intact.
    let delta = textureLoad(residual, vec2i(id.xy / 2u), 0)[(id.y & 1u) * 2u + (id.x & 1u)];
    if (gameTexture) {
        let native = vec2i(id.xy / 2u);
        let center = textureLoad(source, native, 0);
        // The GE tests alpha independently of RGB. Keep coverage and the RGB of
        // transparent texels intact, and avoid mixing transparent mattes at edges.
        let reconstruct = center.a > 0.0 && abs(base.a - center.a) < 0.5 / 255.0;
        let rgb = select(center.rgb, clamp(base.rgb + vec3f(delta), vec3f(0), vec3f(1)), reconstruct);
        textureStore(result, vec2i(id.xy), vec4f(rgb, center.a));
        if (all((id.xy & vec2u(1)) == vec2u(0))) {
            textureStore(result, native + vec2i(0, i32(size.y)), center);
        }
        return;
    }
    let rgb = clamp(base.rgb + vec3f(delta * base.a), vec3f(0), vec3f(base.a));
    textureStore(result, vec2i(id.xy), vec4f(rgb, base.a));
}
`;
