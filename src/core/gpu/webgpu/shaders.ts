import {spriteTexturePlaneWords} from '../gpu_sprite';
import {parameterStruct} from './parameters';
import {spriteTapHeaderWords, spriteTapWords} from './sprite_taps';

export enum Effect {
    Through = 1, Projected = 2, Sprite = 4, Point = 8, Triangle = 16, Flat = 32,
    Lighting = 64, Fog = 128, Environment = 256, Projection = 512, Immediate = 1024,
    Textured = 2048, ColorPlane = 4096, TexturePlane = 8192, SpritePlane = 16384,
    Feedback = 32768, Dither = 65536, Depth = 131072, ClampDepth = 262144, CullStrip = 524288, ScaledSprite = 1048576,
    Magnify = 2097152, MaskedSprite = 4194304, DoubleAlphaAdd = 8388608, FixedSource = 16777216,
    StripUV = 33554432, AtlasQuads = 67108864, StripBias = 134217728, AlphaAdd = 268435456,
    CenteredLine = 536870912, ScaleDestination = 1073741824, StencilBlend = 2147483648,
}

export const texturePlaneWords = 28;
export const primitiveIndexFeature = 'primitive-index' as GPUFeatureName;

export function geShader(primitiveIndex: boolean, dynamicEffects = false, occlusion?: 'less-equal' | 'greater-equal',
                         textureSampling: 'general' | 'magnified-repeat' = 'general', additiveSprites = false) {
    const qualifier = dynamicEffects ? 'const' : 'override';
    const bufferedPlanes = dynamicEffects ? (primitiveIndex ? '(p.expansion.w != 0.0)' : 'false') : 'bufferedTexturePlanes';
    return /* wgsl */ `
${primitiveIndex ? 'enable primitive_index;' : ''}
${parameterStruct}
${Object.entries(Effect).filter(([, value]) => typeof value === 'number')
    .map(([name, value]) => 'const ' + name + ' = ' + value + 'u;').join('\n')}

@group(0) @binding(0) var<uniform> p: Draw;
@group(0) @binding(1) var<storage, read> vertices: array<u32>;
@group(0) @binding(2) var<storage, read> segments: array<vec2i>;
@group(1) @binding(0) var image: texture_2d<f32>;
@group(1) @binding(1) var previousColor: texture_2d<f32>;
@group(1) @binding(2) var previousStencil: texture_2d<u32>;
@group(1) @binding(3) var previousDepth: texture_depth_2d;

${qualifier} effectMask: u32 = 0xffffffffu;
${qualifier} requiredEffects: u32 = 0u;
override bufferedTexturePlanes: bool = false;
// Linear minification and magnification with zero edge bias. Values 1 and 2
// select meshes without and with mipmaps, respectively.
${qualifier} linearMeshSampling: u32 = 0u;
fn has(flag: u32) -> bool { return (((p.geometry.w & effectMask) | requiredEffects) & flag) != 0u; }

struct Varyings {
    @builtin(position) position: vec4f,
    // GE colors vary linearly in screen space, independent of clip W.
    @location(0) @interpolate(linear) color: vec4f,
    @location(1) @interpolate(linear) secondary: vec3f,
    @location(2) uv: vec3f,
    @location(3) depthFog: vec2f,
    @location(4) @interpolate(flat) flatColor: vec4f,
    @location(5) @interpolate(flat) flatSpecular: vec3f,
    @location(6) @interpolate(flat) spritePlane: vec4i,
    @location(7) @interpolate(flat) spriteBasis: vec4f,
    @location(8) @interpolate(flat) spriteUV: vec4f,
    @location(9) @interpolate(flat) mipLevel: i32,
}

// GE vertex strides need only byte or halfword alignment. Pulling attributes
// from the packed stream avoids padding every guest vertex on the CPU.
fn word(address: u32) -> u32 {
    return vertices[address >> 2u] >> ((address & 3u) * 8u);
}
fn component(address: u32, kind: u32, unsigned: bool) -> f32 {
    let v = word(address);
    if (kind == 1u) { return select(f32(i32(v << 24u) >> 24u), f32(v & 255u), unsigned); }
    if (kind == 2u) { return select(f32(i32(v << 16u) >> 16u), f32(v & 65535u), unsigned); }
    return bitcast<f32>(v);
}
fn xyz(address: u32, kind: u32) -> vec3f {
    let step = 1u << (kind - 1u);
    return vec3f(component(address, kind, false), component(address + step, kind, false),
                 component(address + 2u * step, kind, false));
}
fn scale(kind: u32) -> f32 {
    return select(select(1.0, 32768.0, kind == 2u), 128.0, kind == 1u);
}
fn vertexColor(address: u32, kind: u32) -> vec4f {
    if (kind < 4u) { return p.ambient; }
    let bits = word(address);
    if (kind == 7u) { return unpack4x8unorm(bits); }
    if (kind == 6u) {
        return vec4f((vec4u(bits) >> vec4u(0,4,8,12)) & vec4u(15)) / 15.0;
    }
    let shifts = select(vec3u(0,5,10), vec3u(0,5,11), kind == 4u);
    let widths = select(vec3u(5), vec3u(5,6,5), kind == 4u);
    let rgb = (vec3u(bits) >> shifts) & ((vec3u(1) << widths) - 1u);
    let expanded = (rgb << (8u - widths)) | (rgb >> (2u * widths - 8u));
    return vec4f(vec3f(expanded) / 255.0, select(0.0, 1.0, kind == 4u || (bits & 32768u) != 0u));
}
fn skin(base: u32, v: vec4f) -> vec4f {
    // GE weights use unsigned fixed point for byte and short inputs.
    // Skin in model space before applying the homogeneous transform.
    var result = vec3f(0);
    for (var i = 0u; i < p.weights.x; i++) {
        let weight = component(base + p.weights.y + i * p.weights.z, p.weights.w, true) / scale(p.weights.w);
        result += (p.bones[i] * v).xyz * weight;
    }
    return vec4f(result, v.w);
}

fn truncate24(v: f32) -> f32 { return bitcast<f32>(bitcast<u32>(v) & 0xffffff00u); }
fn float24(v: vec3f) -> vec3f { return bitcast<vec3f>(bitcast<vec3u>(v) & vec3u(0xffffff00u)); }
fn exponents(v: vec4f) -> vec4f {
    return vec4f((bitcast<vec4u>(v) >> vec4u(23)) & vec4u(255)) - 127.0;
}
fn reciprocal(q: f32) -> f32 {
    let bits = bitcast<u32>(q);
    let exponent = i32((bits >> 23u) & 255u);
    if (exponent == 0 || exponent == 255) { return 1.0 / q; }
    let mantissa = (bits >> 8u) & 32767u;
    let segment = segments[mantissa >> 8u];
    let value = (64 * segment.x + 63 + segment.y * i32(mantissa & 255u)) >> 7u;
    // Scale the table result exactly. An approximate exp2 can turn 1/w
    // into slightly less than 1 at w=1 and select the previous texel.
    return sign(q) * ldexp(f32(value), 111 - exponent);
}
fn reciprocalSqrt(value: f32) -> f32 {
    let bits = bitcast<u32>(value);
    let exponent = i32((bits >> 23u) & 255u) - 127;
    if (exponent == -127 || exponent == 128) { return inverseSqrt(value); }
    let mantissa = (bits >> 8u) & 32767u;
    let segment = segments[128 + ((exponent & 1) << 7u) + i32(mantissa >> 8u)];
    let result = (64 * segment.x + 63 + segment.y * i32(mantissa & 255u)) >> 7u;
    return ldexp(f32(result), -16 - (exponent >> 1u));
}

// Products are aligned to the largest exponent before the GE adds them.
fn matrixRow(v: vec4f, row: vec4f) -> f32 {
    let e = select(vec4f(-256), exponents(v) + exponents(row), v * row != vec4f(0));
    let largest = max(max(e.x, e.y), max(e.z, e.w));
    if (largest < -111.0 || largest >= 143.0) { return truncate24(dot(v, row)); }
    let weight = ldexp(1.0, i32(largest) - 15);
    let a = bitcast<vec4f>(bitcast<vec4u>(v) & vec4u(0xffffff00u));
    let b = bitcast<vec4f>(bitcast<vec4u>(row) & vec4u(0xffffff00u));
    let terms = trunc(a * b / weight);
    return truncate24((terms.x + terms.y + terms.z + terms.w) * weight);
}
fn viewportCoordinate(v: f32, q: f32, factor: f32, center: f32) -> f32 {
    let scaled = truncate24(truncate24(v * q) * factor);
    let largest = max(abs(scaled), abs(center));
    let e = i32((bitcast<u32>(largest) >> 23u) & 255u);
    if (e < 16 || e == 255) { return scaled + center; }
    let weight = ldexp(1.0, e - 142);
    return (trunc(scaled / weight) + trunc(center / weight)) * weight;
}
fn unit(v: vec3f) -> vec3f {
    let l = dot(v,v);
    if (l > 0.0) { return v * inverseSqrt(l); }
    return vec3f(0);
}
fn lightDot(a: vec3f, b: vec3f) -> f32 {
    return matrixRow(vec4f(a, 0), vec4f(b, 0));
}
fn lightDirection(v: vec3f) -> vec3f {
    let l = lightDot(v,v);
    if (l > 0.0) { return float24(v * reciprocalSqrt(l)); }
    return vec3f(0,0,1);
}
fn lightOffset(pos: vec3f, light: vec3f) -> vec3f {
    let translation = p.world[3].xyz;
    let e = max(exponents(vec4f(light,0)), exponents(vec4f(translation,0))).xyz;
    let weight = ldexp(vec3f(1), vec3i(max(vec3f(-126), e - 15.0)));
    let offset = float24((trunc(light / weight) - trunc(translation / weight)) * weight);
    let rows = transpose(p.world);
    let v = vec4f(pos,1);
    return vec3f(matrixRow(v, vec4f(-rows[0].xyz, offset.x)), matrixRow(v, vec4f(-rows[1].xyz, offset.y)),
                 matrixRow(v, vec4f(-rows[2].xyz, offset.z)));
}
fn lightDistance(squared: f32) -> f32 {
    let bits = bitcast<u32>(sqrt(squared)) & 0xffffff00u;
    let value = bitcast<f32>(bits);
    let leading = bitcast<f32>(bits & 0x7f800000u);
    let remainder = value - leading;
    if (squared - leading * leading < remainder * (2.0 * leading + remainder)) {
        return bitcast<f32>(bits - 256u);
    }
    return value;
}
fn lightPower(base: f32, exponent: f32) -> f32 {
    let bits = bitcast<u32>(exponent);
    if ((bits & 0x80000000u) != 0u || exponent == 0.0) { return 1.0; }
    if (!(base > 0.0)) { return 0.0; }
    let power = bitcast<f32>(min(bits, bitcast<u32>(496.0)) & 0xfff80000u);
    let value = (f32(bitcast<i32>(min(base, 1.0)) - 0x3f800000) / 8388608.0) * power;
    return ldexp(1.0 + fract(value), i32(floor(value)));
}
fn lightProduct(a: vec4f, b: vec4f) -> vec4i {
    return ((2 * vec4i(round(a * 255.0)) + 1) * (2 * vec4i(round(b * 255.0)) + 1)) >> vec4u(10);
}
fn scaleLight(rgb: vec3i, factor: f32) -> vec3i {
    return ((2 * rgb + 1) * (2 * i32(saturate(factor) * 256.0) + 1)) >> vec3u(10);
}
fn illuminate(pos: vec3f, sourceNormal: vec3f, eye: vec3f, result: ptr<function, Varyings>) {
    let rows = transpose(p.world);
    let n = vec4f(sourceNormal,0);
    var normal = vec3f(matrixRow(n,rows[0]), matrixRow(n,rows[1]), matrixRow(n,rows[2]));
    let squared = lightDot(normal,normal);
    var inv = 1.0;
    if (squared > 0.0) { inv = reciprocalSqrt(squared); } else { normal = vec3f(0,0,1); }
    let color = (*result).color;
    let ambient = select(p.ambient, color, (p.lighting.x & 1) != 0);
    let diffuse = select(p.diffuse, color, (p.lighting.x & 2) != 0);
    let specular = select(p.specular, color, (p.lighting.x & 4) != 0);
    let primary = lightProduct(p.globalAmbient, ambient);
    var rgb = primary.rgb + vec3i(round(p.emissive.rgb * 255.0));
    var secondary = vec3i(0);
    var enabled = u32(p.lighting.w);
    while (enabled != 0u) {
        let light = p.lights[firstTrailingBit(enabled)];
        enabled &= enabled - 1u;
        let kind = light.position.w;
        var direction = lightDirection(light.position.xyz);
        var attenuation = 1.0;
        var spot = 1.0;
        if (kind != 0.0) {
            let delta = float24(lightOffset(pos, light.position.xyz));
            direction = lightDirection(delta);
            let d = lightDistance(lightDot(delta,delta));
            let factor = dot(light.attenuation.xyz, vec3f(1, d, dot(delta,delta)));
            attenuation = select(0.0, min(1.0, 1.0 / factor), factor > 0.0);
        }
        if (kind >= 2.0) {
            var v = light.spotDirection.xyz;
            let bits = bitcast<vec3u>(v);
            let saturated = (bits & vec3u(0x7f800000u)) == vec3u(0x7f800000u);
            if (any(saturated)) {
                let signs = bitcast<vec3f>((bits & vec3u(0x80000000u)) | vec3u(0x3f800000u));
                v = select(vec3f(0), signs, saturated);
            }
            let l = lightDot(v,v);
            let cosine = select(0.0, truncate24(lightDot(direction,v) * reciprocalSqrt(l)), l > 0.0);
            let cutoffBits = bitcast<u32>(light.spotDirection.w);
            let cutoff = select(light.spotDirection.w, 0.0, cutoffBits > 0xff800000u);
            spot = select(0.0, lightPower(cosine, light.attenuation.w), cosine >= cutoff);
        }
        let facing = truncate24(lightDot(normal, direction) * inv);
        var lambert = max(0.0, facing);
        if (light.diffuse.w == 2.0) { lambert = lightPower(lambert, p.fog.z); }
        rgb += scaleLight(scaleLight(lightProduct(light.ambient, ambient).rgb, attenuation), spot);
        let diffuseColor = scaleLight(lightProduct(light.diffuse, diffuse).rgb, lambert);
        rgb += scaleLight(scaleLight(diffuseColor, attenuation), spot);
        if (light.diffuse.w == 1.0 && facing >= 0.0) {
            let highlight = truncate24(lightDot(normal, lightDirection(direction + eye)) * inv);
            let shine = scaleLight(lightProduct(light.specular, specular).rgb, lightPower(highlight, p.fog.z));
            secondary += scaleLight(scaleLight(shine, attenuation), spot);
        }
    }
    if (p.lighting.y == 0) { rgb += secondary; }
    else { (*result).secondary = saturate(vec3f(secondary) / 255.0); }
    (*result).color = saturate(vec4f(vec4i(rgb,primary.a)) / 255.0);
}
fn shade(index: i32, pos: vec3f, normal: vec3f, eye: vec3f) -> f32 {
    let light = p.lights[index];
    var direction = unit(light.position.xyz - select(pos, vec3f(0), light.position.w == 0.0));
    if (light.diffuse.w == 1.0) { direction = unit(direction + eye); }
    return 0.5 * (dot(direction, normal) + 1.0);
}

// ProjectedSpriteBuffer aligns coverage to whole pixels and adjusts both
// endpoints' UVs. Recover that exact span instead of interpolating rounded
// clip coordinates, which can move a fragment across a 1/16-texel boundary.
fn spriteCorner(base: u32) -> vec4f {
    let pos = xyz(base + p.offsets.x, p.formats.x).xy;
    let addr = base + p.offsets.y;
    let t = p.formats.y;
    return vec4f(pos,component(addr,t,true),component(addr + (1u << (t - 1u)),t,true));
}
// A joined strip can contain both orientations, mirrored tiles and arbitrary
// triangles. Require both screen and texture coordinates to form a rectangle.
fn atlasBounds(id: u32) -> vec4f {
    // A continuous panel has one shared rectangle across all its strips.
    if (p.textureBounds.z > 0) { return vec4f(p.textureBounds) + vec4f(0.5,0.5,-0.5,-0.5); }
    let first = vertexAddress(id & ~3u);
    let a = spriteCorner(first);
    let b = spriteCorner(first + p.geometry.y);
    let c = spriteCorner(first + 2u * p.geometry.y);
    let d = spriteCorner(first + 3u * p.geometry.y);
    let vertical = all(a.xz == b.xz) && all(c.xz == d.xz) && all(a.yw == c.yw) && all(b.yw == d.yw);
    let horizontal = all(a.yw == b.yw) && all(c.yw == d.yw) && all(a.xz == c.xz) && all(b.xz == d.xz);
    let lo = min(a.zw,d.zw);
    let hi = max(a.zw,d.zw);
    if ((vertical || horizontal) && all(lo < hi) && all(lo >= vec2f(0)) && all(hi <= p.mipScales[0].xy) &&
        all(fract(lo) == vec2f(0)) && all(fract(hi) == vec2f(0))) {
        return vec4f(lo + 0.5,hi - 0.5);
    }
    return vec4f(0);
}
fn projectedCorner(base: u32) -> vec4f {
    let pos = xyz(base,3u).xy * p.screen.xy + p.screen.zw;
    // Invert the viewport using the attachment height in PSP pixels. A taller
    // target can remain allocated even when drawing back to the LCD.
    let halfSize = vec2f(256, 0.5 * p.pixel.y / p.pixel.x);
    let pixel = round((vec2f(pos.x, -pos.y) + 1.0) * halfSize);
    let uv = xyz(base + p.offsets.y,3u).xy / scale(p.formats.y);
    return vec4f(pixel,(p.texMatrix * vec4f(uv,0,1)).xy);
}

// Match clipPrimitives for unweighted, depth-clamped triangle strips. Vertices
// behind the near plane are clipped before the GE checks screen coordinates.
fn vertexAddress(id: u32) -> u32 {
    return p.geometry.x + select(id * p.geometry.y, id & 0x00ffffffu, has(StripUV));
}

fn stripMask(index: u32) -> u32 {
    let address = vertexAddress(index) + p.offsets.x;
    let pos = vec4f(float24(xyz(address,p.formats.x) / scale(p.formats.x)),1);
    let rows = transpose(p.mvp);
    let v = vec4f(matrixRow(pos,rows[0]), matrixRow(pos,rows[1]), matrixRow(pos,rows[2]), matrixRow(pos,rows[3]));
    let mask = dot(vec3u(v.xyz > v.www), vec3u(1,4,16)) | dot(vec3u(-v.xyz > v.www), vec3u(2,8,32));
    if (v.z < -v.w) { return mask; }
    if (!(v.w > 0.0 || (v.w < 0.0 && v.z == -v.w))) { return mask | 64u; }
    let q = reciprocal(v.w);
    let x = viewportCoordinate(v.x,q,p.viewport.x,p.viewport.z);
    let y = viewportCoordinate(v.y,q,p.viewport.y,p.viewport.w);
    let limit = 4095.0 + 15.5 / 16.0;
    return select(mask | 64u, mask, x >= 0.0 && x <= limit && y >= 0.0 && y < limit);
}

fn stripVertex(raw: u32) -> u32 {
    let triangle = raw / 3u;
    let start = p.geometry.z + triangle;
    let a = vertices[start];
    let b = vertices[start+1u];
    let c = vertices[start+2u];
    if (a == b || b == c || a == c) { return 0xffffffffu; }
    let x = stripMask(a);
    let y = stripMask(b);
    let z = stripMask(c);
    if (((x | y | z) & 64u) != 0u || (x & y & z) != 0u) { return 0xffffffffu; }
    // Keep connector parity and put the GE's provoking vertex first for flat shading.
    let corner = select(raw % 3u, (raw + 2u) % 3u, has(Flat));
    if (corner == 2u) { return c; }
    return select(a, b, corner != (triangle & 1u));
}

// Expand a pair to A+, B+, B-, A+, B-, A-. Both triangles keep the
// provoking vertex first.
fn lineEndpoint(vertex: u32) -> u32 {
    return array(0u,1u,1u,0u,1u,0u)[vertex % 6u];
}

fn lineOffset(vertex: u32, clip: vec4f) -> vec2f {
    let corner = vertex % 6u;
    let atB = lineEndpoint(vertex) == 1u;
    let index = p.geometry.z + (vertex / 6u) * 2u + select(1u,0u,atB);
    let addr = vertexAddress(vertices[index]) + p.offsets.x;
    let other = p.mvp * vec4f(xyz(addr,p.formats.x) / scale(p.formats.x), 1);
    // Measure the perpendicular in native screen pixels. The homogeneous
    // difference avoids dividing by w at the near plane.
    let delta = (other.xy * clip.w - clip.xy * other.w) * p.viewport.xy;
    let len = length(delta);
    if (!(len > 0.0)) { return vec2f(0); }
    let positive = corner == 0u || corner == 1u || corner == 3u;
    return vec2f(-delta.y,delta.x) * (select(-0.5,0.5,positive != atB) / len);
}

@vertex fn vertexMain(@builtin(vertex_index) vertex: u32, @builtin(instance_index) instance: u32) -> Varyings {
    var out: Varyings;
    var id = vertex;
    if (has(CenteredLine)) {
        id = vertices[p.geometry.z + (vertex / 6u) * 2u + lineEndpoint(vertex)];
    } else if (has(CullStrip)) {
        id = stripVertex(vertex);
        if (id == 0xffffffffu) {
            out.position = vec4f(0,0,-1,1);
            return out;
        }
    }
    let base = vertexAddress(id);
    if (linearMeshSampling != 1u) { out.mipLevel = (p.mip.z << 2u) | p.mip.y; }
    if (has(StripBias)) { out.mipLevel = bitcast<i32>(vertices[u32(p.mip.z) + id]); }
    let kind = p.formats.x;
    var pos = vec4f(xyz(base + p.offsets.x, select(kind, 3u, has(Projected))), 1);
    var normal = p.carriedNormal.xyz;
    var uv = p.carriedUV.xyz;
    out.color = vertexColor(base + p.offsets.z, p.formats.z);
    if (has(Immediate)) {
        let v = unpack4x8unorm(word(base + p.geometry.z));
        out.secondary = v.rgb;
        out.depthFog.y = v.a;
    }
    if (has(AtlasQuads) && !has(Projected)) { out.spriteUV = atlasBounds(id); }
${additiveSprites ? `    out.spritePlane = vec4i(i32(p.geometry.z + (id >> 2u) * u32(p.expansion.w)),0,0,0);
` : `    if (has(SpritePlane)) {
        let start = p.geometry.z + (id >> 2u) * ${spriteTexturePlaneWords}u;
        out.spritePlane = bitcast<vec4i>(vec4u(vertices[start],vertices[start+1],vertices[start+2],vertices[start+3]));
        out.spriteBasis = vec4f(bitcast<vec3f>(vec3u(vertices[start+4], vertices[start+5], vertices[start+6])),0);
        if ((has(ScaledSprite) || has(MaskedSprite)) && out.spriteBasis.x != 0.0) {
            // The first two vertices of each expanded sprite are the guest endpoints.
            let first = p.geometry.x + (id & ~3u) * p.geometry.y;
            let a = spriteCorner(first);
            let b = spriteCorner(first + p.geometry.y);
            let span = b.xy - a.xy;
            let extent = abs(b.zw - a.zw);
            let aligned = all(fract(a) == vec4f(0)) && all(fract(b) == vec4f(0));
            let centered = all(fract(a) == vec4f(0.5)) && all(fract(b) == vec4f(0.5));
            let exact = all(span == extent);
            let lo = min(a.zw,b.zw);
            let hi = max(a.zw,b.zw);
            if (has(MaskedSprite)) {
                // Bitwise copies consume the native texel bits. Off-center
                // bilinear samples invent bits, even within a repeating image.
                if (exact && aligned && all(span > vec2f(0))) { out.spriteBasis.w = 1.0; }
            } else if (all(span > vec2f(0)) && all(extent > vec2f(0)) &&
                all(lo >= vec2f(0)) && all(floor(hi) <= p.mipScales[0].xy)) {
                if (exact && (aligned || centered)) {
                    // The plane uses absolute screen coordinates, so moving both
                    // endpoints and their UVs back half a pixel leaves it unchanged.
                    if (centered) { pos = vec4f(pos.xy - 0.5,pos.zw); }
                    out.spriteBasis.w = 1.0;
                    if (has(Magnify)) { out.spriteUV = vec4f(floor(lo) + 0.5,floor(hi) - 0.5); }
                } else if (aligned) {
                    out.spriteUV = vec4f(lo + 0.5,hi - 0.5);
                }
            }
        }
    }
`}    if (has(Textured) && (p.formats.y != 0u || (has(Projected) && has(Projection)))) {
        let addr = base + p.offsets.y;
        let t = p.formats.y;
        if (has(Projected)) { uv = xyz(addr, 3u); }
        else { uv = vec3f(component(addr, t, true), component(addr + (1u << (t - 1u)), t, true), 0); }
        if (!has(Projected) || !has(Projection)) {
            let finite = (bitcast<vec3u>(uv) & vec3u(0x7f800000u)) != vec3u(0x7f800000u);
            uv = select(vec3f(0),uv,finite);
            if (t == 1u || (t == 2u && !has(Through))) { uv /= scale(t); }
        }
    }

    var shift = -p.pixel.zw;
    var clip: vec4f;
    if (has(Projected)) {
        clip = vec4f(pos.xy * p.screen.xy + p.screen.zw, pos.z, 1);
        if (has(Lighting | Depth | Fog)) { pos = vec4f(xyz(base + 28u, 3u), 1); }
        if (has(Lighting)) { normal = xyz(base + 40u, 3u); }
    } else {
        if (has(Through)) {
            if (kind == 1u) { pos = vec4f(0,0,0,1); }
            if (kind == 2u && pos.z < 0.0) { pos.z += 65536.0; }
            if (kind == 3u) {
                pos = vec4f(trunc(pos.xy * 16.0) / 16.0, select(0.0, trunc(min(pos.z,65535.0)), pos.z > 0.0), 1);
            }
            if (has(Point)) { pos = vec4f(floor(pos.xy) + 0.5, pos.zw); }
        } else { pos = vec4f(pos.xyz / scale(kind), 1); }
        if (p.weights.x > 0u) { pos = skin(base,pos); }
        if (p.formats.w != 0u && has(Lighting | Environment | Projection)) {
            normal = xyz(base + p.offsets.w, p.formats.w) / scale(p.formats.w);
            if (p.weights.x > 0u) { normal = skin(base, vec4f(normal,0)).xyz; }
        }
        clip = p.mvp * pos;
        if (has(CenteredLine)) { shift += lineOffset(vertex,clip); }
        var xy = clip.xy;
        if (!has(Through)) {
            if (has(ClampDepth) && clip.w < 0.0 && clip.z == -clip.w) { clip *= -1.0; }
            xy = clip.xy * select(vec2f(1), vec2f(-1), p.viewport.xy * vec2f(1,-1) < vec2f(0));
            if (has(Triangle | Point) && clip.w > 0.0) {
                let rows = transpose(p.mvp);
                let w = matrixRow(pos,rows[3]);
                if (w > 0.0 && all(p.viewport.xy != vec2f(0))) {
                    let q = reciprocal(w);
                    let screen = vec2f(viewportCoordinate(matrixRow(pos,rows[0]), q, p.viewport.x, p.viewport.z),
                                       viewportCoordinate(matrixRow(pos,rows[1]), q, p.viewport.y, p.viewport.w));
                    xy = (floor(screen * 16.0) / 16.0 - p.viewport.zw) * vec2f(1,-1) / abs(p.viewport.xy) * clip.w;
                }
            }
            if (has(Point)) {
                let flips = vec2f(2,-2);
                let size = abs(p.viewport.xy) * 2.0;
                let screen = (xy / (flips * clip.w) + 0.5) * size;
                let center = floor(floor(screen * 16.0 + 0.5) / 16.0) + 0.5;
                xy = (center / size - 0.5) * flips * clip.w;
            }
        }
        if (!${bufferedPlanes} && has(TexturePlane) && !has(Projection) && p.expansion.z > 0.0) {
            let i = select(select(2, 1, id == p.vertexIds.y), 0, id == p.vertexIds.x);
            let screen = vec2f(p.vertexX[i], p.vertexY[i]);
            let center = vec2f(dot(p.vertexX.xyz,vec3f(1.0/3.0)),dot(p.vertexY.xyz,vec3f(1.0/3.0)));
            xy = (screen + (screen - center) * p.expansion.z) * clip.w;
        }
        xy += p.bias.xy * clip.w;
        if (!has(Through)) { xy = xy * p.screen.xy + clip.w * p.screen.zw; }
        clip = vec4f(xy, clip.zw);
    }
    // WebGPU clips at z=0. Keep just the near-plane intersection for GE-clamped geometry.
    var z = (clip.z + clip.w) * 0.5;
    if (!has(Through) && p.weights.w == 0u) {
        z = select(clip.w * 0.5, z / 256.0, has(ClampDepth));
    }
    if (has(Point)) {
        // WebGPU points cover one host pixel. Instances fill the scaled PSP pixel.
        let ratio = u32(p.pixel.x);
        shift += (vec2f(f32(instance % ratio),f32(instance / ratio)) + 0.5) / p.pixel.x - 0.5;
    }
    out.position = vec4f(clip.xy + shift * vec2f(2.0/512.0,-2.0*p.pixel.x/p.pixel.y) * clip.w, z, clip.w);
    if (has(Depth)) {
        if (has(Through)) {
            out.depthFog.x = pos.z * clip.w;
        } else if (has(ClampDepth) && !has(Projected) && clip.z < -clip.w) {
            // WebGPU clips this vertex after shading. Keep its homogeneous
            // depth unclamped so the new vertex lands on the same depth plane.
            out.depthFog.x = clip.z * p.depth.x + clip.w * p.depth.y;
        } else {
            let rows = transpose(p.mvp);
            var depth = floor(viewportCoordinate(matrixRow(pos,rows[2]), reciprocal(matrixRow(pos,rows[3])), p.depth.x, p.depth.y));
            if (has(ClampDepth)) { depth = clamp(depth, 0.0, 65535.0); }
            out.depthFog.x = depth * clip.w;
        }
    }

    let world = p.world * pos;
    if (has(Fog) && !has(Immediate)) {
        let fogDepth = truncate24((p.view * world).z + p.fog.x);
        let fog = select(fogDepth * p.fog.y, 0.0, fogDepth == 0.0 || p.fog.y == 0.0);
        let bits = bitcast<u32>(fog);
        let factor = select(min(255.0,floor(256.0 * fog)), 255.0, bits >= 0x3f800000u);
        out.depthFog.y = select(factor / 255.0, 0.0, (bits & 0x80000000u) != 0u) * clip.w;
    }
    if (p.lighting.z != 0) { normal = -normal; }
    let eye = unit(transpose(p.view)[2].xyz);
    if (has(Lighting)) { illuminate(pos.xyz,normal,eye,&out); }
    if (has(Textured)) {
        if (has(Projection)) {
            if (has(Projected)) { out.uv = uv; }
            else {
                var source = pos.xyz;
                if (p.shade.z == 1) { source = vec3f(uv.xy,0); }
                if (p.shade.z == 2) { source = unit(normal); }
                if (p.shade.z == 3) { source = normal; }
                out.uv = (p.texMatrix * vec4f(source,1)).xyz;
            }
        } else {
            if (has(StripUV)) {
                // Byte offsets in the index stream free the stride word for the UV table.
                let start = p.geometry.y + (id >> 24u) * 4u;
                let t = bitcast<vec4f>(vec4u(vertices[start],vertices[start+1u],vertices[start+2u],vertices[start+3u]));
                out.uv = vec3f(uv.xy * t.xy + t.zw, 0);
            } else {
                out.uv = (p.texMatrix * vec4f(uv,1)).xyz;
            }
            if (has(Projected) && p.formats.y != 0u) {
                let first = p.geometry.x + (id & ~3u) * p.geometry.y;
                let a = projectedCorner(first);
                let b = projectedCorner(first + p.geometry.y);
                let span = b.xy - a.xy;
                let rotate = span.x * span.y < 0.0;
                let slope = (b.zw-a.zw) / select(span,span.yx,rotate);
                out.spriteBasis = vec4f(a.xy,select(0.0,1.0,rotate),0);
                out.spriteUV = vec4f(a.zw,slope);
                if (has(AtlasQuads)) {
                    // The subpixels outside the first and last PSP pixel centers
                    // can pick up a neighbouring glyph. Keep the PSP sample
                    // range and leave sprites whose UVs actually wrap alone.
                    let lo = min(a.zw,b.zw);
                    let hi = max(a.zw,b.zw);
                    if (all(lo >= vec2f(0)) && all(hi <= vec2f(1)) && all(abs(span) >= vec2f(1))) {
                        let inset = abs(slope) * 0.5;
                        let firstCenter = lo + inset;
                        let lastCenter = max(firstCenter,hi - inset);
                        out.spritePlane = bitcast<vec4i>(vec4f(firstCenter,lastCenter));
                        out.spriteBasis.w = 1.0;
                    }
                }
            }
            if (has(Environment)) {
                let n = unit((p.world * vec4f(normal,0)).xyz);
                out.uv = vec3f(shade(p.shade.x,world.xyz,n,eye), shade(p.shade.y,world.xyz,n,eye),0);
            }
            if (has(Triangle) && !has(Through)) {
                let q = reciprocal(matrixRow(pos,transpose(p.mvp)[3]));
                out.uv = vec3f(float24(float24(out.uv) * q).xy, q) * clip.w;
            }
        }
    }
    out.flatColor = out.color;
    out.flatSpecular = out.secondary;
    return out;
}

fn wrapTexel(coord: i32, size: i32, mode: i32) -> i32 {
    if (mode != 0) { return clamp(coord, 0, size - 1); }
    // A power-of-two mask wraps negative texels as well as positive ones.
    // Resident framebuffer regions can have other sizes.
    if ((size & (size - 1)) == 0) { return coord & (size - 1); }
    let remainder = coord % size;
    return select(remainder, remainder + size, remainder < 0);
}
fn texel(coord: vec2i, rect: vec4i) -> vec4i {
    let xy = vec2i(wrapTexel(coord.x,rect.z,p.filterMode.z),wrapTexel(coord.y,rect.w,p.filterMode.w));
    return loadTexel(xy + rect.xy);
}
fn loadTexel(xy: vec2i) -> vec4i {
    return vec4i(round(textureLoad(image, xy, 0) * 255.0));
}
fn adjacentTexels(coord: i32, size: i32, mode: i32) -> vec2i {
    let pair = vec2i(coord,coord+1);
    let end = size - 1;
    if (mode != 0) { return clamp(pair,vec2i(0),vec2i(end)); }
    if ((size & end) == 0) { return pair & vec2i(end); }
    // Both taps share a period. The second crosses the seam only at the end.
    let remainder = coord % size;
    let first = select(remainder,remainder+size,remainder<0);
    return vec2i(first,select(first+1,0,first==end));
}
fn lerpTexels(a: vec4i, b: vec4i, fraction: i32) -> vec4i {
    // Keep the GE truncation after each axis, including negative differences.
    return a + (((b - a) * fraction) >> vec4u(4));
}
fn sampleRect(coord: vec2f, rect: vec4i, bilinear: bool) -> vec4i {
    if (rect.z == 0) { return vec4i(0); }
    let scaled = coord * 16.0;
    let fixed = vec2i(select(vec2f(0), scaled, abs(scaled) < vec2f(2147483648.0)));
    if (!bilinear) { return texel(fixed >> vec2u(4), rect); }
    // Both filtering passes truncate to bytes and use four fractional bits.
    let whole = (fixed - 8) >> vec2u(4);
    let f = (fixed - 8) & vec2i(15);
    let x = adjacentTexels(whole.x,rect.z,p.filterMode.z) + rect.x;
    let y = adjacentTexels(whole.y,rect.w,p.filterMode.w) + rect.y;
    let top = lerpTexels(loadTexel(vec2i(x.x,y.x)), loadTexel(vec2i(x.y,y.x)), f.x);
    let bottom = lerpTexels(loadTexel(vec2i(x.x,y.y)), loadTexel(vec2i(x.y,y.y)), f.x);
    return lerpTexels(top, bottom, f.y);
}
fn sampleLevel(uv: vec2f, level: i32, bilinear: bool) -> vec4i {
    return sampleRect(uv * p.mipScales[level].xy, p.mipRects[level], bilinear);
}
fn lodLog(v: f32) -> i32 { return i32((bitcast<u32>(v) >> 19u) & 4095u) - 2032; }
// Catmull-Rom interpolates the original texel centers. Bound all sixteen
// taps independently so the kernel cannot pull color from another sprite.
fn cubicWeights(t: f32) -> vec4f {
    let s = 1.0 - t;
    return vec4f(-0.5*t*s*s, 1.0-t*t*(2.5-1.5*t), 1.0-s*s*(2.5-1.5*s), -0.5*s*t*t);
}
fn sampleBicubic(coord: vec2f, bounds: vec4i) -> vec4i {
    let rect = p.mipRects[0];
    let pos = coord - 0.5;
    let base = vec2i(floor(pos)) - 1;
    let wx = cubicWeights(fract(pos.x));
    let wy = cubicWeights(fract(pos.y));
    var sum = vec4f(0);
    for (var y = 0; y < 4; y++) {
        var row = vec4f(0);
        for (var x = 0; x < 4; x++) {
            var xy = base + vec2i(x,y);
            if (has(Through)) {
                xy = clamp(xy, bounds.xy, bounds.zw - 1);
            } else {
                xy = vec2i(wrapTexel(xy.x,rect.z,p.filterMode.z),wrapTexel(xy.y,rect.w,p.filterMode.w));
            }
            let c = textureLoad(image, xy + rect.xy, 0);
            // Transparent padding can contain any RGB. Filter in premultiplied space.
            let a = select(1.0, c.a, p.textureMode.y != 0);
            row += vec4f(c.rgb * a, a) * wx[x];
        }
        sum += row * wy[y];
    }
    if (sum.a <= 0.0) {
        // Zero alpha may select a visible color in the PSP's alpha test.
        var xy = vec2i(floor(coord));
        if (has(Through)) { xy = clamp(xy, bounds.xy, bounds.zw - 1); }
        return vec4i(texel(xy, rect).rgb, 0);
    }
    return vec4i(round(saturate(vec4f(sum.rgb / sum.a, sum.a)) * 255.0));
}
fn sampleTexture(uv: vec2f, base: vec2f, q: f32, gradient: f32, bounds: vec4i, mipLevel: i32) -> vec4i {${textureSampling === 'magnified-repeat' ? `
    let zoom = max(length(dpdx(base)), length(dpdy(base))) < 1.0;
    let rect = p.mipRects[0];
    let coord = select(base, base * 4.0, zoom);
    let region = select(rect, vec4i(0, 0, rect.zw * 4), zoom);
    let scaled = coord * 16.0;
    let fixed = vec2i(select(vec2f(0), scaled, abs(scaled) < vec2f(2147483648.0))) - 8;
    let whole = fixed >> vec2u(4);
    let f = fixed & vec2i(15);
    let mask = region.zw - 1;
    let first = (whole & mask) + region.xy;
    let next = ((whole + 1) & mask) + region.xy;
    let top = lerpTexels(loadTexel(first), loadTexel(vec2i(next.x, first.y)), f.x);
    let bottom = lerpTexels(loadTexel(vec2i(first.x, next.y)), loadTexel(next), f.x);
    return lerpTexels(top, bottom, f.y);` : `
    let coord = base;
    let alwaysLinear = linearMeshSampling != 0u;
    let mip = linearMeshSampling == 2u || (!alwaysLinear && p.mip.x != 0);
    if (!mip && !has(Magnify) && (alwaysLinear || p.filterMode.x == p.filterMode.y)) {
        return sampleRect(coord, p.mipRects[0], alwaysLinear || p.filterMode.y != 0);
    }
    let dx = dpdx(coord);
    let dy = dpdy(coord);
    if (!mip) {
        let footprint = max(length(dx),length(dy));
        if (has(Magnify) && footprint < 1.0 && (!has(Through) || all(bounds.zw > bounds.xy))) {
            let reconstruction = p.mipScales[0].w;
            let factor = abs(reconstruction);
            if (factor == 0.0) { return sampleBicubic(coord, bounds); }
            let size = p.mipRects[0].zw;
            var origin = vec2i(0);
            if (has(Through)) {
                // Fall back to the bounded kernel where either reconstruction
                // would sample across internal sprite atlas edges.
                let inset = select(2, 4, reconstruction < 0);
                let lo = select(bounds.xy+inset, bounds.xy, bounds.xy == vec2i(0));
                let hi = select(bounds.zw-inset, bounds.zw, bounds.zw == size);
                let radius = 0.5 / factor;
                if (any(coord < vec2f(lo)+radius) || any(coord > vec2f(hi)-radius)) {
                    return sampleBicubic(coord, bounds);
                }
                // The native band shares the reconstructed region's origin.
                // Recover the logical-to-physical offset in scaled texels.
                let nativeY = i32(textureDimensions(image).y) / (i32(factor) + 1) * i32(factor);
                origin = (p.mipRects[0].xy - vec2i(0,nativeY)) * i32(factor);
            }
            return sampleRect(coord * factor, vec4i(origin,size * i32(factor)), alwaysLinear || p.filterMode.y != 0);
        }
        return sampleRect(coord, p.mipRects[0], alwaysLinear || select(p.filterMode.y,p.filterMode.x,footprint > 1.0) != 0);
    }
    let mode = mipLevel & 3;
    var detail = mipLevel >> 2u;
    if (mode == 0) {
        let slope = max(abs(dx),abs(dy));
        detail += select(lodLog(max(slope.x,slope.y)),lodLog(gradient) - lodLog(q),gradient >= 0.0);
    } else if (mode == 2) {
        detail += 16 + lodLog(p.mipScales[0].z) - lodLog(q);
    }
    let bilinear = alwaysLinear || select(p.filterMode.y,p.filterMode.x,detail > 0) != 0;
    let lod = clamp(detail, 0, p.mip.x * 16);
    let level = (lod + select(0,8,p.mip.w == 0)) >> 4u;
    let fraction = select(0,lod & 15,p.mip.w != 0);
    let color = sampleLevel(uv,level,bilinear);
    if (fraction == 0) { return color; }
    return (color * (16 - fraction) + sampleLevel(uv,level+1,bilinear) * fraction) >> vec4u(4);`}
}
fn combine(color: vec4i, sample: vec4i) -> vec4i {
    if (p.textureMode.w == 0) { return vec4i(sample.rgb, select(255, sample.a, p.textureMode.y != 0)); }
    let mode = p.textureMode.x;
    let scaleRGB = p.textureMode.z;
    var alpha = color.a;
    if (p.textureMode.y != 0 && mode != 1) {
        alpha = select(((color.a + 1) * sample.a) >> 8u, sample.a, mode == 3);
    }
    var rgb: vec3i;
    switch mode {
        case 0: { rgb = ((color.rgb + 1) * sample.rgb * scaleRGB) >> vec3u(8); }
        case 1: {
            rgb = sample.rgb * scaleRGB;
            if (p.textureMode.y != 0) {
                rgb = (((color.rgb + 1) * (255-sample.a) + (sample.rgb + 1) * sample.a) * scaleRGB) >> vec3u(8);
            }
        }
        case 2: { rgb = (((255-sample.rgb) * color.rgb + sample.rgb * p.textureEnv.rgb + 255) * scaleRGB) >> vec3u(8); }
        case 3: { rgb = sample.rgb * scaleRGB; }
        default: { rgb = (color.rgb + sample.rgb) * scaleRGB; }
    }
    return vec4i(min(rgb,vec3i(255)),alpha);
}
struct TextureInterpolation {
    base: vec3i, dx: vec3i, dy: vec3i, scale: vec4f,
    edgeBase: vec4i, edgeX: vec3i, edgeY: vec3i,
}
fn texturePlaneWordsAt(at: u32) -> vec4u {
    return vec4u(vertices[at],vertices[at+1u],vertices[at+2u],vertices[at+3u]);
}
fn textureInterpolation(at: u32) -> TextureInterpolation {
    ${primitiveIndex ? `if (${bufferedPlanes}) {
        return TextureInterpolation(bitcast<vec4i>(texturePlaneWordsAt(at)).xyz,
            bitcast<vec4i>(texturePlaneWordsAt(at+4u)).xyz, bitcast<vec4i>(texturePlaneWordsAt(at+8u)).xyz,
            bitcast<vec4f>(texturePlaneWordsAt(at+12u)), bitcast<vec4i>(texturePlaneWordsAt(at+16u)),
            bitcast<vec4i>(texturePlaneWordsAt(at+20u)).xyz, bitcast<vec4i>(texturePlaneWordsAt(at+24u)).xyz);
    }` : ''}
    return TextureInterpolation(p.textureBase.xyz, p.textureDx.xyz, p.textureDy.xyz, p.textureScale,
        p.edgeBase, p.edgeX.xyz, p.edgeY.xyz);
}
fn planeAt(pixel: vec2i, plane: TextureInterpolation) -> vec3f {
    let sum = plane.base + pixel.x * plane.dx + pixel.y * plane.dy;
    return float24(vec3f(sum >> vec3u(14)) * plane.scale.xyz);
}
fn inside(pixel: vec2i, plane: TextureInterpolation) -> bool {
    return all(plane.edgeBase.xyz + pixel.x * plane.edgeX + pixel.y * plane.edgeY >= vec3i(0));
}
fn spanQ(pixel: vec2i, plane: TextureInterpolation) -> f32 {
    // Mip selection is shared by a span of four pixels from the plane anchor.
    let first = ((pixel.x >> 6u) << 6u) + 8;
    let start = select(first+48,first,plane.edgeBase.w > 0);
    let step = plane.edgeBase.w * 16;
    var x = start + step;
    if (!inside(vec2i(x,pixel.y),plane)) {
        for (var lane = 0; lane < 4; lane++) {
            let candidate = start + lane * step;
            if (inside(vec2i(candidate,pixel.y),plane)) { x = candidate; break; }
        }
    }
    return planeAt(vec2i(x,pixel.y),plane).z;
}
fn blendFactor(mode: i32, other: vec3i, src: i32, dst: i32, fixed: vec3i) -> vec3i {
    switch mode {
        case 0: { return other; }
        case 1: { return 255 - other; }
        case 2: { return vec3i(src); }
        case 3: { return vec3i(255-src); }
        case 4: { return vec3i(dst); }
        case 5: { return vec3i(255-dst); }
        case 6: { return vec3i(2*src); }
        case 7: { return vec3i(255-2*src); }
        case 8: { return vec3i(2*dst); }
        case 9: { return vec3i(255-2*dst); }
        default: { return fixed; }
    }
}
fn term(color: vec3i, factor: vec3i) -> vec3i {
    return sign(factor) * (((color*2+1) * (abs(factor)*2+1)) >> vec3u(10));
}
fn blendColor(src: vec4i, dst: vec3i, alpha: i32) -> vec3i {
    let op = p.blend.z;
    if (op < 0) { return src.rgb; }
    if (op == 3) { return min(src.rgb,dst); }
    if (op == 4) { return max(src.rgb,dst); }
    if (op == 5) { return abs(src.rgb-dst); }
    let lhs = term(src.rgb,blendFactor(p.blend.x,dst,src.a,alpha,p.fixSource.rgb));
    let rhs = term(dst,blendFactor(p.blend.y,src.rgb,src.a,alpha,p.fixDest.rgb));
    if (op == 1) { return lhs - rhs; }
    if (op == 2) { return rhs - lhs; }
    return lhs + rhs;
}
fn logicColor(src: vec3i, dst: vec3i) -> vec3i {
    switch p.blend.w {
        case 0: { return vec3i(0); }
        case 1: { return src & dst; }
        case 2: { return src & ~dst; }
        case 3: { return src; }
        case 4: { return ~src & dst; }
        case 5: { return dst; }
        case 6: { return src ^ dst; }
        case 7: { return src | dst; }
        case 8: { return ~(src | dst); }
        case 9: { return ~(src ^ dst); }
        case 10: { return ~dst; }
        case 11: { return src | ~dst; }
        case 12: { return ~src; }
        case 13: { return ~src | dst; }
        case 14: { return ~(src & dst); }
        default: { return vec3i(255); }
    }
}
fn alphaPass(a: i32) -> bool {
    let alpha = a & p.alphaTest.z;
    let reference = p.alphaTest.y & p.alphaTest.z;
    switch p.alphaTest.x {
        case 0: { return false; }
        case 2: { return alpha == reference; }
        case 3: { return alpha != reference; }
        case 4: { return alpha < reference; }
        case 5: { return alpha <= reference; }
        case 6: { return alpha > reference; }
        case 7: { return alpha >= reference; }
        default: { return true; }
    }
}

struct Fragment {
    @location(0) color: vec4f,
    @builtin(frag_depth) depth: f32,
}
${additiveSprites ? additiveSpriteFragment : `@fragment fn fragmentMain(v: Varyings${primitiveIndex ? ', @builtin(primitive_index) primitive: u32' : ''}) -> Fragment {
    let texturePlane = ${primitiveIndex ? `p.geometry.z + primitive * ${texturePlaneWords}u` : '0u'};
    let pixel = v.position.xy / p.pixel.x + p.pixel.zw;
    let subpixel = vec2i(floor(pixel * 16.0));
    let q = v.position.w;
    // Undo the edge bias in the affine planes. Screen Y grows downwards.
    var offset = p.bias.zw * vec2f(1,-1);
    if (!${bufferedPlanes} && has(TexturePlane) && !has(Projection)) { offset += (v.position.xy - p.expansion.xy) * p.expansion.z; }
    var depthFog = v.depthFog * q;
    if (linearMeshSampling == 0u) { depthFog += dpdx(depthFog) * offset.x + dpdy(depthFog) * offset.y; }
    let depth = floor(depthFog.x);${occlusion ? `
    // Let the hardware comparison decide within one PSP depth unit.
    let opaqueDepth = textureLoad(previousDepth,vec2i(v.position.xy),0) * 65535.0;
    if (${occlusion === 'greater-equal' ? 'depth + 1.0 < opaqueDepth' : 'depth > opaqueDepth + 1.0'}) { discard; }` : ''}
    var color = select(v.color,v.flatColor,has(Flat));
    var specular = select(v.secondary,v.flatSpecular,has(Flat));
    if (has(Triangle) && !has(Flat)) {
        if (linearMeshSampling == 0u) {
            color += dpdx(color) * offset.x + dpdy(color) * offset.y;
            specular += dpdx(specular) * offset.x + dpdy(specular) * offset.y;
        }
        color = floor(color * 255.0 + 1.0/32768.0) / 255.0;
        specular = floor(specular * 255.0 + 1.0/65536.0) / 255.0;
    }
    var rgba = vec4i(round(saturate(color) * 255.0));
    if (has(ColorPlane)) {
        let plane = p.colorBase + subpixel.x * p.colorDx + subpixel.y * p.colorDy;
        rgba = clamp(plane >> vec4u(14),vec4i(0),vec4i(255));
    }
    if (has(Textured)) {
        var uv = v.uv.xy;
        var bounds = p.textureBounds;
        var lodQ = q;
        var gradient = -1.0;
        if (has(Projection) || (has(Triangle) && (!has(Through) || has(TexturePlane)))) {
            var stq = v.uv;
            var sliceEnd = 0.0;
            if (has(TexturePlane)) {
                let plane = textureInterpolation(texturePlane);
                stq = planeAt(subpixel,plane);
                sliceEnd = plane.scale.w;
                if (p.mip.x > 0 && !has(Projection)) {
                    lodQ = spanQ(subpixel,plane);
                    let slope = vec2f(max(abs(plane.dx.xy),abs(plane.dy.xy))) * plane.scale.xy * p.mipScales[0].xy / 1024.0;
                    gradient = max(slope.x,slope.y);
                }
            } else if (has(Triangle)) {
                let plane = stq * q;
                let dx = dpdx(plane);
                let dy = dpdy(plane);
                stq = plane;
                if (linearMeshSampling == 0u) { stq += dx * offset.x + dy * offset.y; }
                let truncated = bitcast<vec3f>(bitcast<vec3u>(stq) & vec3u(0xfffffe00u));
                stq = select(stq,truncated,abs(dx) + abs(dy) == vec3f(0));
            }
            uv = select(vec2f(0),vec2f(1.0-1.0/65536.0),has(Projection));
            if (stq.z > 0.0) { uv = stq.xy * reciprocal(stq.z); }
            if (has(TexturePlane) && !has(Projection)) {
                uv = float24(vec3f(uv,0)).xy;
                // Upscaling adds samples outside the native centers. Keep their
                // bilinear taps in the same slice before applying repeat wrap.
                let end = sliceEnd;
                if (end > 0.0) {
                    let inset = 0.5 / p.mipScales[0].x;
                    uv.x = clamp(uv.x, end - 1.0 + inset, end - inset);
                }
            }
        } else if (has(Projected) && p.formats.y != 0u) {
            let delta = pixel - v.spriteBasis.xy;
            uv = v.spriteUV.xy + select(delta,delta.yx,v.spriteBasis.z != 0.0) * v.spriteUV.zw;
            if (has(AtlasQuads) && v.spriteBasis.w != 0.0) {
                let limits = bitcast<vec4f>(v.spritePlane);
                uv = clamp(uv,limits.xy,limits.zw);
            }
        } else if (has(Triangle) || (has(Sprite) && has(Through))) {
            let plane = vec3f(uv * q, q);
            let corrected = plane + dpdx(plane) * offset.x + dpdy(plane) * offset.y;
            uv = corrected.xy / corrected.z;
            if (has(SpritePlane) && v.spriteBasis.x != 0.0) {
                let coord = select(subpixel,subpixel.yx,v.spriteBasis.z != 0.0);
                let sum = v.spritePlane.xy + coord * v.spritePlane.zw;
                uv = float24(vec3f(vec2f(sum >> vec2u(14)) * v.spriteBasis.xy,0)).xy;
                if (has(ScaledSprite) || has(MaskedSprite)) {
                    let size = p.mipScales[0].xy;
                    if (has(Magnify)) { bounds = vec4i(v.spriteUV + vec4f(0,0,0.5,0.5)); }
                    if (v.spriteBasis.w != 0.0 && !has(Magnify)) {
                        uv = (floor(uv * size) + 0.5) / size;
                    } else if (v.spriteUV.z > 0.0) {
                        uv = clamp(uv * size, v.spriteUV.xy, v.spriteUV.zw) / size;
                    }
                }
                let slope = vec2f(abs(v.spritePlane.zw)) * v.spriteBasis.xy * p.mipScales[0].xy / 1024.0;
                gradient = max(slope.x,slope.y);
            }
        }
        var texelCoord = uv * p.mipScales[0].xy;
        if (has(AtlasQuads) && !has(Projected) && v.spriteUV.z > 0.0) {
            // Preserve the exact texel centers through the GE's fixed-point conversion.
            texelCoord = clamp(texelCoord, v.spriteUV.xy, v.spriteUV.zw);
        }
        var sample = sampleTexture(uv,texelCoord,lodQ,gradient,bounds,v.mipLevel);
        if (has(Magnify) && has(ScaledSprite) && p.filterMode.y == 0 && p.textureMode.y != 0 && p.alphaTest.x > 1) {
            // A nearest-filtered glyph can use alpha as a discrete mask. Even
            // a tiny reconstructed alpha would pass a greater-than-zero test.
            // The original atlas is packed below the xBRZ image in mip 0.
            let original = sampleLevel(uv, 0, false);
            if (sample.a != original.a) { sample = original; }
        }
        rgba = combine(rgba,sample);
    }
    if (has(Depth) && !(depth >= p.depth.z && depth <= p.depth.w)) { discard; }
    if (!${bufferedPlanes} && has(TexturePlane) && !has(Projection) && p.expansion.z > 0.0 &&
        !inside(subpixel,textureInterpolation(texturePlane))) { discard; }
    if (!alphaPass(rgba.a) || (p.alphaTest.w != 0 && (rgba.a & p.alphaTest.w) == 0)) { discard; }
    var rgb = clamp(rgba.rgb + vec3i(round(specular * 255.0)),vec3i(0),vec3i(255));
    if (has(Fog)) {
        let factor = i32(round(saturate(depthFog.y) * 255.0));
        rgb = (rgb * factor + vec3i(round(p.fogColor.rgb * 255.0)) * (255-factor) + 255) >> vec3u(8);
    }
    // The GE tests the fogged source even on stencil-only passes. A failed
    // color test discards the fragment before it can modify the stencil.
    if (p.colorTest.x != 1) {
        let packed = rgb.r | (rgb.g << 8u) | (rgb.b << 16u);
        let equal = (packed & p.colorTest.z) == p.colorTest.y;
        if (p.colorTest.x == 0 || equal != (p.colorTest.x == 2)) { discard; }
    }
    var dest = vec3i(0);
    if (has(StencilBlend)) {
        let alpha = i32(textureLoad(previousStencil,vec2i(v.position.xy),0).x);
        rgb = term(rgb, vec3i(alpha));
    } else if (has(Feedback)) {
        let xy = vec2i(v.position.xy);
        dest = vec3i(round(textureLoad(previousColor,xy,0).rgb * 255.0));
        var alpha = 0;
        if (p.framebuffer.y != 0) { alpha = i32(textureLoad(previousStencil,xy,0).x); }
        rgb = blendColor(vec4i(rgb,rgba.a),dest,alpha);
    } else if (has(AlphaAdd)) {
        rgb = term(rgb, vec3i(rgba.a));
    } else if (has(DoubleAlphaAdd)) {
        rgb = term(rgb, vec3i(2 * rgba.a));
        // Only the blend unit consumes this alpha. Stencil writes are separate.
        rgba.a = min(255, 2 * rgba.a);
    } else if (has(ScaleDestination)) {
        // RGB * dst + dst * alpha. Split at GE unity (128 * 2) so an
        // alpha of 128 leaves the destination unchanged on every overlap.
        let gain = 2 * rgba.a;
        rgb = vec3i(max(0, gain - 256));
        rgba.a = min(255, gain);
    } else if (has(FixedSource)) {
        rgb = term(rgb, p.fixSource.rgb);
    }
    if (has(Dither)) {
        let cell = vec2u(floor(pixel)) & vec2u(3);
        let nibble = (p.dither[cell.y] >> (cell.x * 4u)) & 15;
        rgb += select(nibble - 16,nibble,nibble < 8);
    }
    rgb = clamp(rgb,vec3i(0),vec3i(255));
    if (has(Feedback)) {
        rgb = logicColor(rgb,dest);
        rgb = ((rgb & ~p.writeMask.rgb) | (dest & p.writeMask.rgb)) & vec3i(255);
    }
    if (p.framebuffer.x == 2) {
        rgb = (rgb >> vec3u(4)) * 17;
    } else if (p.framebuffer.x < 2) {
        let bits = select(vec3u(5),vec3u(5,6,5),p.framebuffer.x == 0);
        rgb = ((rgb >> (8u - bits)) << (8u - bits)) | (rgb >> bits);
    }
    // A failed GE depth test adds no light but still zeros stencil and its
    // alpha mirror. A discard here would keep the old mask for the next triangle.
    if (p.framebuffer.w != 0) {
        let stored = round(textureLoad(previousDepth,vec2i(v.position.xy),0) * 65535.0);
        if (depth < stored) { rgb = vec3i(0); }
    }
    // Mirror a stencil write only after texture and alpha tests use the source alpha.
    let alpha = select(rgba.a, p.framebuffer.z, p.framebuffer.z >= 0);
    return Fragment(vec4f(vec4i(rgb,alpha)) / 255.0, depth / 65535.0);
}
`}`;
}

const additiveSpriteFragment = /* wgsl */ `
@fragment fn fragmentMain(v: Varyings) -> Fragment {
    let pixel = v.position.xy / p.pixel.x + p.pixel.zw;
    let subpixel = vec2i(floor(pixel * 16.0));
    let group = u32(v.spritePlane.x);
    let sampleAxis = subpixel[vertices[group]];
    let count = i32(vertices[group + 3u]);
    let first = clamp(((sampleAxis - bitcast<i32>(vertices[group + 2u])) >> 4u) + 1, 0, count);
    let end = clamp(((sampleAxis - bitcast<i32>(vertices[group + 1u])) >> 4u) + 1, 0, count);
    let start = group + ${spriteTapHeaderWords}u;
    var rgb = vec3i(0);
    for (var tap = start + u32(first) * ${spriteTapWords}u; tap < start + u32(end) * ${spriteTapWords}u; tap += ${spriteTapWords}u) {
        let coord = select(subpixel,subpixel.yx,vertices[tap + 6u] != 0u);
        let base = bitcast<vec2i>(vec2u(vertices[tap],vertices[tap + 1u]));
        let rate = bitcast<vec2i>(vec2u(vertices[tap + 2u],vertices[tap + 3u]));
        let scale = bitcast<vec2f>(vec2u(vertices[tap + 4u],vertices[tap + 5u]));
        let uv = float24(vec3f(vec2f((base + coord * rate) >> vec2u(14)) * scale,0)).xy;
        let sample = sampleRect(uv * p.mipScales[0].xy,p.mipRects[0],true).rgb;
        let tint = vec3i((vec3u(vertices[tap + 7u]) >> vec3u(0,8,16)) & vec3u(255));
        rgb += ((tint + 1) * sample) >> vec3u(8);
    }
    // With unit blend factors, saturated addition of the original byte
    // contributions is associative. The pipeline preserves destination alpha.
    return Fragment(vec4f(vec3f(min(rgb,vec3i(255))) / 255.0,0.0),0.0);
}
`;
