/*!
 * FidelityFX Super Resolution Sample
 *
 * Copyright (c) 2021 Advanced Micro Devices, Inc. All rights reserved.
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files(the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and / or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions :
 * The above copyright notice and this permission notice shall be included in
 * all copies or substantial portions of the Software.
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT.IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
 * THE SOFTWARE.
 */
// WGSL port of the FP32 EASU and RCAS passes in AMD's ffx_fsr1.h.
// https://github.com/GPUOpen-Effects/FidelityFX-FSR/blob/master/ffx-fsr/ffx_fsr1.h
export const presentationShader = /* wgsl */ `
@group(0) @binding(0) var image: texture_2d<f32>;
// Visible input and output extents. GE textures include stride and sometimes extra rows.
@group(0) @binding(1) var<uniform> sizes: vec4f;
@group(0) @binding(2) var linearSampler: sampler;

@vertex fn corner(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
    return vec4f(f32((i << 1u) & 2u) * 2.0 - 1.0, f32(i & 2u) * 2.0 - 1.0, 0, 1);
}

@fragment fn opaque(@builtin(position) pos: vec4f) -> @location(0) vec4f {
    return vec4f(textureLoad(image, vec2i(pos.xy), 0).rgb, 1);
}

@fragment fn blit(@builtin(position) pos: vec4f) -> @location(0) vec4f {
    let pixel = vec2u(pos.xy);
    if (any(pixel >= textureDimensions(image))) { return vec4f(0); }
    return textureLoad(image, vec2i(pixel), 0);
}

fn pixel(p: vec2i) -> vec3f {
    return textureLoad(image, clamp(p, vec2i(0), vec2i(sizes.xy) - 1), 0).rgb;
}

fn sampleLinear(p: vec2f) -> vec3f {
    let clamped = clamp(p, vec2f(0.5), sizes.xy - 0.5);
    return textureSampleLevel(image, linearSampler, clamped / vec2f(textureDimensions(image)), 0.0).rgb;
}

fn luma(c: vec3f) -> f32 { return dot(c, vec3f(0.299, 0.587, 0.114)); }

// FXAA with a bounded directional search and a local luma range check.
@fragment fn fxaa(@builtin(position) pos: vec4f) -> @location(0) vec4f {
    let p = min(vec2i(pos.xy), vec2i(sizes.xy) - 1);
    let center = pixel(p);
    let nw = luma(pixel(p + vec2i(-1, -1)));
    let ne = luma(pixel(p + vec2i( 1, -1)));
    let sw = luma(pixel(p + vec2i(-1,  1)));
    let se = luma(pixel(p + vec2i( 1,  1)));
    let lo = min(luma(center), min(min(nw, ne), min(sw, se)));
    let hi = max(luma(center), max(max(nw, ne), max(sw, se)));
    if (hi - lo < max(0.03125, hi * 0.125)) { return vec4f(center, 1); }
    let dir = vec2f((sw + se) - (nw + ne), (nw + sw) - (ne + se));
    let reduce = max((nw + ne + sw + se) / 32.0, 1.0 / 128.0);
    let span = clamp(dir / (min(abs(dir.x), abs(dir.y)) + reduce), vec2f(-8), vec2f(8));
    let uv = vec2f(p) + 0.5;
    let narrow = (sampleLinear(uv - span / 6.0) + sampleLinear(uv + span / 6.0)) * 0.5;
    let wide = narrow * 0.5 + (sampleLinear(uv - span * 0.5) + sampleLinear(uv + span * 0.5)) * 0.25;
    let y = luma(wide);
    return vec4f(select(wide, narrow, y < lo || y > hi), 1);
}

// EASU estimates the local gradient and edge strength at each of the four nearest texels.
fn edge(up: vec3f, left: vec3f, center: vec3f, right: vec3f, down: vec3f) -> vec3f {
    let weights = vec3f(0.5, 1, 0.5);
    let a = vec2f(dot(left, weights), dot(up, weights));
    let b = vec2f(dot(right, weights), dot(down, weights));
    let mid = dot(center, weights);
    let delta = max(abs(a - mid), abs(b - mid));
    let strength = saturate(abs(b - a) / max(delta, vec2f(0.00001)));
    return vec3f(b - a, dot(strength, strength));
}

struct Kernel {
    dir: vec2f,
    stretch: vec2f,
    lobe: f32,
}

fn tap(kernel: Kernel, offset: vec2f, rgb: vec3f) -> vec4f {
    let dir = kernel.dir;
    let rotated = vec2f(dot(offset, dir), dot(offset, vec2f(-dir.y, dir.x))) * kernel.stretch;
    let r2 = min(dot(rotated, rotated), 1.0 / kernel.lobe);
    let base = 0.4 * r2 - 1.0;
    let window = kernel.lobe * r2 - 1.0;
    let weight = (1.5625 * base * base - 0.5625) * window * window;
    return vec4f(rgb, 1) * weight;
}

@fragment fn easu(@builtin(position) pos: vec4f) -> @location(0) vec4f {
    let source = pos.xy * sizes.xy / sizes.zw - 0.5;
    let p = vec2i(floor(source));
    let t = fract(source);
    //     b c
    //   e f g h
    //   i j k l
    //     n o
    let b = pixel(p + vec2i( 0, -1));
    let c = pixel(p + vec2i( 1, -1));
    let e = pixel(p + vec2i(-1,  0));
    let f = pixel(p);
    let g = pixel(p + vec2i( 1,  0));
    let h = pixel(p + vec2i( 2,  0));
    let i = pixel(p + vec2i(-1,  1));
    let j = pixel(p + vec2i( 0,  1));
    let k = pixel(p + vec2i( 1,  1));
    let l = pixel(p + vec2i( 2,  1));
    let n = pixel(p + vec2i( 0,  2));
    let o = pixel(p + vec2i( 1,  2));

    let gradient = mix(mix(edge(b,e,f,g,j), edge(c,f,g,h,k), t.x),
                       mix(edge(f,i,j,k,n), edge(g,j,k,l,o), t.x), t.y);
    let norm = dot(gradient.xy, gradient.xy);
    let dir = select(vec2f(1,0), gradient.xy * inverseSqrt(max(norm, 1.0/32768.0)), norm >= 1.0/32768.0);
    let strength = gradient.z * gradient.z * 0.25;
    let stretch = 1.0 / max(abs(dir.x), abs(dir.y));
    let kernel = Kernel(dir, mix(vec2f(1), vec2f(stretch, 0.5), strength), mix(0.5, 0.21, strength));
    let sum = tap(kernel, vec2f(0,-1)-t, b) + tap(kernel, vec2f(1,-1)-t, c)
            + tap(kernel, vec2f(-1,0)-t, e) + tap(kernel, vec2f(0,0)-t, f)
            + tap(kernel, vec2f(1,0)-t, g) + tap(kernel, vec2f(2,0)-t, h)
            + tap(kernel, vec2f(-1,1)-t, i) + tap(kernel, vec2f(0,1)-t, j)
            + tap(kernel, vec2f(1,1)-t, k) + tap(kernel, vec2f(2,1)-t, l)
            + tap(kernel, vec2f(0,2)-t, n) + tap(kernel, vec2f(1,2)-t, o);
    let lo = min(min(f,g), min(j,k));
    let hi = max(max(f,g), max(j,k));
    return vec4f(clamp(sum.rgb / sum.a, lo, hi), 1);
}

fn upscaled(p: vec2i) -> vec3f {
    return textureLoad(image, clamp(p, vec2i(0), vec2i(textureDimensions(image)) - 1), 0).rgb;
}

// RCAS at one stop of attenuation. Guard flat black and white neighborhoods.
@fragment fn rcas(@builtin(position) pos: vec4f) -> @location(0) vec4f {
    let p = min(vec2i(pos.xy), vec2i(textureDimensions(image)) - 1);
    let center = upscaled(p);
    let up = upscaled(p + vec2i(0,-1));
    let down = upscaled(p + vec2i(0,1));
    let left = upscaled(p + vec2i(-1,0));
    let right = upscaled(p + vec2i(1,0));
    let lo = min(min(up, down), min(left, right));
    let hi = max(max(up, down), max(left, right));
    let dark = min(lo, center) / max(4.0 * hi, vec3f(0.00001));
    let light = (1.0 - max(hi, center)) / max(4.0 * (1.0 - lo), vec3f(0.00001));
    let limit = min(dark, light);
    let lobe = -0.5 * min(0.1875, min(limit.r, min(limit.g, limit.b)));
    let rgb = (center + lobe * (up + down + left + right)) / (1.0 + 4.0 * lobe);
    return vec4f(rgb, 1);
}
`;
