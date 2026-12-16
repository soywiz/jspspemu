// https://plugins.jetbrains.com/plugin/6993-glsl-support

import {geReciprocalSqrtTable, geReciprocalTable} from '../gpu_math';

//language=glsl
const geReciprocalShader = `
  const highp ivec2 reciprocalSegment[128] = ivec2[](${geReciprocalTable.map(([base, slope]) => `ivec2(${base}, ${slope})`).join(', ')});

  highp float geReciprocal(highp float q) {
    highp uint bits = floatBitsToUint(q);
    highp int exponent = int((bits >> 23u) & 255u);
    if (exponent == 0 || exponent == 255) return 1.0 / q;
    highp uint mantissa = (bits >> 8u) & 32767u;
    highp ivec2 segment = reciprocalSegment[mantissa >> 8u];
    highp int value = (64 * segment.x + 63 + segment.y * int(mantissa & 255u)) >> 7;
    return sign(q) * (float(value) / 65536.0) * exp2(float(127 - exponent));
  }
`;

//language=glsl
export const shader_frag = `
precision mediump float;

out vec4 fragColor;

//#define DEBUG 1

uniform int u_enableColors;
uniform int u_enableTextures;
uniform int u_enableBilinear;
uniform int u_framebufferFormat;
#ifdef CLEAR_MODE
  uniform int u_clearStencilBit;
#endif

#ifdef FRAMEBUFFER_FEEDBACK
  uniform highp sampler2D u_framebufferColor;
  uniform highp sampler2D u_framebufferStencil;
  uniform bool u_blendReadsStencil;
  uniform highp ivec3 u_blendMode;
  uniform highp ivec3 u_blendFixSource;
  uniform highp ivec3 u_blendFixDestination;
  uniform highp ivec3 u_colorWriteMask;
  uniform int u_logicOp;

  highp ivec3 blendFactor(int mode, ivec3 other, int sourceAlpha, int destAlpha, ivec3 fixedColor) {
    if (mode == 0) return other;
    if (mode == 1) return 255 - other;
    if (mode == 2) return ivec3(sourceAlpha);
    if (mode == 3) return ivec3(255 - sourceAlpha);
    if (mode == 4) return ivec3(destAlpha);
    if (mode == 5) return ivec3(255 - destAlpha);
    if (mode == 6) return ivec3(sourceAlpha * 2);
    if (mode == 7) return ivec3(255 - sourceAlpha * 2);
    if (mode == 8) return ivec3(destAlpha * 2);
    if (mode == 9) return ivec3(255 - destAlpha * 2);
    return fixedColor;
  }

  highp ivec3 blendTerm(highp ivec3 color, highp ivec3 factor) {
    // The GE truncates each product before combining the source and destination.
    return sign(factor) * (((color * 2 + 1) * (abs(factor) * 2 + 1)) >> 10);
  }

  highp ivec3 blendFramebuffer(highp ivec4 source, highp ivec3 dest, int destAlpha) {
    int equation = u_blendMode.z;
    if (equation == 3) return min(source.rgb, dest);
    if (equation == 4) return max(source.rgb, dest);
    if (equation == 5) return abs(source.rgb - dest);
    highp ivec3 lhs = blendTerm(source.rgb, blendFactor(u_blendMode.x, dest, source.a, destAlpha, u_blendFixSource));
    highp ivec3 rhs = blendTerm(dest, blendFactor(u_blendMode.y, source.rgb, source.a, destAlpha, u_blendFixDestination));
    if (equation == 1) return lhs - rhs;
    if (equation == 2) return rhs - lhs;
    return lhs + rhs;
  }

  highp ivec3 logicColor(highp ivec3 source, highp ivec3 dest) {
    switch (u_logicOp) {
      case 0: return ivec3(0);
      case 1: return source & dest;
      case 2: return source & ~dest;
      case 3: return source;
      case 4: return ~source & dest;
      case 5: return dest;
      case 6: return source ^ dest;
      case 7: return source | dest;
      case 8: return ~(source | dest);
      case 9: return ~(source ^ dest);
      case 10: return ~dest;
      case 11: return source | ~dest;
      case 12: return ~source;
      case 13: return ~source | dest;
      case 14: return ~(source & dest);
      case 15: return ivec3(255);
    }
    return source;
  }
#endif

#if defined(VERTEX_COLOR) || defined(LIGHTING)
  #ifdef FLAT_SHADING
  flat
  #endif
  in highp vec4 v_Color;
#else
  uniform vec4 uniformColor;
#endif

#if defined(LIGHTING) || defined(IMMEDIATE)
  #ifdef FLAT_SHADING
  flat
  #endif
  in highp vec3 v_Specular;
#endif

#ifdef FOG
  in highp float v_Fog;
  uniform vec4 u_fogColor;
#endif

#ifdef COLOR_PLANE
  uniform highp ivec4 u_geColorBase;
  uniform highp ivec4 u_geColorDx;
  uniform highp ivec4 u_geColorDy;
#endif
#ifdef DITHERING
  uniform highp ivec4 u_geDitherMatrix;
#endif
#ifdef TEXTURE_PLANE
  uniform highp ivec3 u_geTextureBase;
  uniform highp ivec3 u_geTextureDx;
  uniform highp ivec3 u_geTextureDy;
  uniform highp vec3 u_geTextureScale;
  #ifndef TEXTURE_PROJECTION
    uniform highp ivec3 u_geTextureEdgeBase;
    uniform highp ivec3 u_geTextureEdgeX;
    uniform highp ivec3 u_geTextureEdgeY;
    uniform highp vec3 u_geRasterExpansion;
  #endif
  #if defined(MIPMAPS) && !defined(TEXTURE_PROJECTION)
    uniform int u_geTextureSpanDirection;
  #endif
#endif
#ifdef SPRITE_TEXTURE_PLANE
  flat in highp ivec4 v_SpriteTexturePlane;
  flat in highp vec3 v_SpriteTextureScale;
#endif
#if defined(COLOR_PLANE) || defined(TEXTURE_PLANE) || defined(SPRITE_TEXTURE_PLANE) || defined(DITHERING)
  uniform highp vec2 u_gePixelCoordinates;
  uniform highp vec2 u_gePixelOffset;
  highp vec2 gePixelPosition() {
    return vec2(gl_FragCoord.x, u_gePixelCoordinates.y - gl_FragCoord.y) / u_gePixelCoordinates.x + u_gePixelOffset;
  }
#endif

#ifdef GE_DEPTH
  in highp float v_geDepth;
  uniform highp vec2 u_geDepthLimit;
#endif

#ifdef VERTEX_TEXTURE
  uniform sampler2D uSampler;
  uniform vec2 textureSize;
  uniform highp vec2 u_textureCoordinateScale;
  uniform vec2 pixelSize;
  uniform vec2 u_geFilter;
  uniform vec2 u_geWrap;
  uniform int u_textureFunction;
  uniform int u_textureAlpha;
  uniform int u_textureColorScale;
  uniform vec3 u_textureEnvColor;
  in highp vec4 v_Texcoord;

  #ifdef MIPMAPS
    uniform int u_mipmapMaxLevel;
    uniform int u_mipmapMode;
    uniform int u_mipmapBias;
    uniform int u_mipmapLinear;
    uniform highp float u_mipmapSlope;
    uniform ivec4 u_mipmapRect[8];
    uniform highp vec2 u_mipmapScale[8];

    int lodLog(highp float value) {
      // The GE uses the exponent and four leading mantissa bits as a fixed-point logarithm.
      return int((floatBitsToUint(value) >> 19u) & 4095u) - 2032;
    }
  #endif

  highp int wrapTexel(highp int coordinate, int size, float wrapMode) {
    if (wrapMode > 0.0) return clamp(coordinate, 0, size - 1);
    return coordinate >= 0 ? coordinate % size : size - 1 - ((-1 - coordinate) % size);
  }

  ivec4 readTexel(highp ivec2 coordinate, ivec4 rect) {
    ivec2 size = rect.zw;
    coordinate = ivec2(wrapTexel(coordinate.x, size.x, u_geWrap.x), wrapTexel(coordinate.y, size.y, u_geWrap.y));
    return ivec4(round(texelFetch(uSampler, coordinate + rect.xy, 0) * 255.0));
  }

  ivec4 sampleTextureLevel(highp vec2 texel, ivec4 rect, bool linear) {
    // Both filters truncate the coordinate to 1/16 of a texel before applying wrap or clamp.
    highp vec2 scaled = texel * 16.0;
    bvec2 inRange = bvec2(scaled.x > -2147483648.0 && scaled.x < 2147483648.0,
                         scaled.y > -2147483648.0 && scaled.y < 2147483648.0);
    highp ivec2 fixedPoint = ivec2(mix(vec2(0.0), scaled, inRange));
    if (!linear) return readTexel(fixedPoint >> 4, rect);

    // Linear filtering samples around the texel center and truncates each pass to bytes.
    fixedPoint -= 8;
    highp ivec2 whole = fixedPoint >> 4;
    ivec2 fraction = fixedPoint & 15;
    ivec4 top = (readTexel(whole, rect) * (16 - fraction.x) + readTexel(whole + ivec2(1, 0), rect) * fraction.x) >> 4;
    ivec4 bottom = (readTexel(whole + ivec2(0, 1), rect) * (16 - fraction.x) + readTexel(whole + ivec2(1, 1), rect) * fraction.x) >> 4;
    return (top * (16 - fraction.y) + bottom * fraction.y) >> 4;
  }

  #ifdef MIPMAPS
    ivec4 sampleMip(highp vec2 uv, int level, bool linear) {
      ivec4 rect = u_mipmapRect[level];
      if (rect.z == 0) return ivec4(0);
      return sampleTextureLevel(uv * u_mipmapScale[level], rect, linear);
    }
  #endif

  vec4 sampleTexture(highp vec2 uv, highp float lodQ, highp float autoGradient) {
    highp vec2 texel = uv * u_textureCoordinateScale;
    #ifdef MIPMAPS
      int detail = u_mipmapBias;
      if (u_mipmapMode == 0) {
        if (autoGradient >= 0.0) {
          detail += lodLog(autoGradient) - lodLog(lodQ);
        } else {
          highp vec2 gradient = max(abs(dFdx(texel)), abs(dFdy(texel)));
          detail += lodLog(max(gradient.x, gradient.y));
        }
      } else if (u_mipmapMode == 2) {
        detail += 16 + lodLog(u_mipmapSlope) - lodLog(lodQ);
      }
      bool linear = (detail > 0 ? u_geFilter.x : u_geFilter.y) != 0.0;
      int lod = clamp(detail, 0, u_mipmapMaxLevel * 16);
      int level = (lod + (u_mipmapLinear == 0 ? 8 : 0)) >> 4;
      int fraction = u_mipmapLinear != 0 ? lod & 15 : 0;
      ivec4 color = sampleMip(uv, level, linear);
      if (fraction != 0) color = (color * (16 - fraction) + sampleMip(uv, level + 1, linear) * fraction) >> 4;
      return vec4(color) / 255.0;
    #else
      bool linear = u_geFilter.x != 0.0 && u_geFilter.y != 0.0;
      if (u_geFilter.x != u_geFilter.y) {
        bool minifying = max(length(dFdx(texel)), length(dFdy(texel))) > 1.0;
        linear = (minifying ? u_geFilter.x : u_geFilter.y) != 0.0;
      }
      return vec4(sampleTextureLevel(texel, ivec4(0, 0, ivec2(textureSize)), linear)) / 255.0;
    #endif
  }

  vec4 combineTexture(highp vec4 primary, highp vec4 sampled) {
    highp ivec4 color = ivec4(round(clamp(primary, 0.0, 1.0) * 255.0));
    highp ivec4 texel = ivec4(round(sampled * 255.0));
    highp ivec3 rgb;
    int alpha = color.a;
    if (u_textureAlpha != 0 && u_textureFunction != 1) {
      alpha = u_textureFunction == 3 ? texel.a : ((color.a + 1) * texel.a) >> 8;
    }

    // Double before truncating so the extra fractional bit contributes to the result.
    switch (u_textureFunction) {
      case 0: // Modulate
        rgb = ((color.rgb + 1) * texel.rgb * u_textureColorScale) >> 8;
        break;
      case 1: // Decal
        rgb = u_textureAlpha == 0 ? texel.rgb * u_textureColorScale :
          (((color.rgb + 1) * (255 - texel.a) + (texel.rgb + 1) * texel.a) * u_textureColorScale) >> 8;
        break;
      case 2: { // Blend
        ivec3 env = ivec3(round(u_textureEnvColor * 255.0));
        rgb = (((255 - texel.rgb) * color.rgb + texel.rgb * env + 255) * u_textureColorScale) >> 8;
        break;
      }
      case 3: // Replace
        rgb = texel.rgb * u_textureColorScale;
        break;
      default: // Add, including reserved values
        rgb = (color.rgb + texel.rgb) * u_textureColorScale;
        break;
    }
    return vec4(min(rgb, ivec3(255)), alpha) / 255.0;
  }
#endif

#ifdef ALPHATEST
  uniform int alphaTestFunc;
  uniform int alphaTestReference;
  uniform int alphaTestMask;
#endif

uniform float time;
#if defined(TRIANGLE_PRIMITIVE) || defined(THROUGH_SPRITE) || (defined(GE_DEPTH) && defined(LINE_PRIMITIVE))
  uniform highp vec4 u_rasterEdgeBias;

  highp vec2 rasterInterpolationOffset() {
    highp vec2 offset = u_rasterEdgeBias.zw;
    #if defined(TEXTURE_PLANE) && !defined(TEXTURE_PROJECTION)
      offset += (gl_FragCoord.xy - u_geRasterExpansion.xy) * u_geRasterExpansion.z;
    #endif
    return offset;
  }

  highp vec4 originalRasterSample(highp vec4 value) {
    // Undo the viewport translation for interpolation using the affine value/w and 1/w planes.
    highp float reciprocalW = gl_FragCoord.w;
    highp vec4 plane = value * reciprocalW;
    highp vec2 offset = rasterInterpolationOffset();
    plane += dFdx(plane) * offset.x + dFdy(plane) * offset.y;
    reciprocalW += dFdx(reciprocalW) * offset.x + dFdy(reciprocalW) * offset.y;
    return plane / reciprocalW;
  }
  highp vec4 originalLinearSample(highp vec4 value) {
    highp vec4 plane = value * gl_FragCoord.w;
    highp vec2 offset = rasterInterpolationOffset();
    return plane + dFdx(plane) * offset.x + dFdy(plane) * offset.y;
  }
#endif

#if defined(TEXTURE_PROJECTION) || (defined(VERTEX_TEXTURE) && defined(TRIANGLE_PRIMITIVE) && (!defined(TRANSFORM_2D) || defined(TEXTURE_PLANE)))
  ${geReciprocalShader}

  highp vec3 perspectiveTextureSample(highp vec3 value) {
    #ifdef TRIANGLE_PRIMITIVE
      // The GE stores each perspective numerator and denominator in screen-space planes.
      highp vec3 plane = value * gl_FragCoord.w;
      highp vec3 horizontal = dFdx(plane);
      highp vec3 vertical = dFdy(plane);
      highp vec2 offset = u_rasterEdgeBias.zw;
      highp vec3 sampleValue = plane + horizontal * offset.x + vertical * offset.y;
      // A constant plane keeps 15 significant bits at the exponent of its single value.
      bvec3 constant = equal(abs(horizontal) + abs(vertical), vec3(0.0));
      return mix(sampleValue, uintBitsToFloat(floatBitsToUint(sampleValue) & uvec3(0xfffffe00u)), constant);
    #else
      return value;
    #endif
  }

#endif

#ifdef TEXTURE_PLANE
  highp vec3 texturePlaneSample(highp ivec2 subpixel) {
    // Intermediate terms may wrap. The sum fits a signed int at the pixels sampled by the triangle.
    highp uvec3 sum = uvec3(u_geTextureBase) + uint(subpixel.x) * uvec3(u_geTextureDx) +
      uint(subpixel.y) * uvec3(u_geTextureDy);
    highp ivec3 stq = ivec3(sum) >> 14;
    return uintBitsToFloat(floatBitsToUint(vec3(stq) * u_geTextureScale) & uvec3(0xffffff00u));
  }

  #ifndef TEXTURE_PROJECTION
    bool insideTextureTriangle(highp int x, highp int y) {
      return all(greaterThanEqual(u_geTextureEdgeBase + x * u_geTextureEdgeX + y * u_geTextureEdgeY, ivec3(0)));
    }
  #endif

  #if defined(MIPMAPS) && !defined(TEXTURE_PROJECTION)
    highp float textureSpanQ(highp ivec2 subpixel) {
      // The GE takes one mip level per group of four pixels, starting from the edge with the plane anchor.
      highp int first = ((subpixel.x >> 6) << 6) + 8;
      highp int start = u_geTextureSpanDirection > 0 ? first : first + 48;
      highp int step = u_geTextureSpanDirection * 16;
      highp int sampleX = start + step;
      if (!insideTextureTriangle(sampleX, subpixel.y)) {
        for (int lane = 0; lane < 4; lane++) {
          highp int candidate = start + lane * step;
          if (insideTextureTriangle(candidate, subpixel.y)) {
            sampleX = candidate;
            break;
          }
        }
      }
      return texturePlaneSample(ivec2(sampleX, subpixel.y)).z;
    }
  #endif
#endif

void main() {
  #ifdef GE_DEPTH
    // Multiplying by the fragment's reciprocal W restores screen-linear depth interpolation.
    highp float depth = v_geDepth * gl_FragCoord.w;
    #if defined(TRIANGLE_PRIMITIVE) || defined(LINE_PRIMITIVE) || defined(THROUGH_SPRITE)
      highp vec2 offset = rasterInterpolationOffset();
      depth += dFdx(depth) * offset.x + dFdy(depth) * offset.y;
    #endif
    depth = floor(depth);
    if (!(depth >= u_geDepthLimit.x && depth <= u_geDepthLimit.y)) discard;
    gl_FragDepth = depth / 65535.0;
  #endif
  #ifdef DEBUG
    #ifdef VERTEX_TEXTURE
      fragColor = vec4(v_Texcoord.s, v_Texcoord.t, 0.0, 1.0);
    #else
      fragColor = vec4(1.0, 0.0, 0.0, 1.0);
    #endif
    return;
  #else
    #if defined(VERTEX_COLOR) || defined(LIGHTING)
      fragColor = v_Color;
      #if defined(TRIANGLE_PRIMITIVE) && !defined(FLAT_SHADING)
        highp vec4 color = originalLinearSample(v_Color);
        // Allow half a GE interpolation step for WebGL rounding before truncating to bytes.
        color = floor(color * 255.0 + 1.0 / 32768.0) / 255.0;
        fragColor = color;
      #endif
      #ifdef COLOR_PLANE
        highp ivec2 subpixel = ivec2(floor(gePixelPosition() * 16.0));
        highp ivec4 geColor = (u_geColorBase + subpixel.x * u_geColorDx + subpixel.y * u_geColorDy) >> 14;
        fragColor = vec4(clamp(geColor, ivec4(0), ivec4(255))) / 255.0;
      #endif
    #else
      fragColor = uniformColor;
    #endif

    #ifdef VERTEX_TEXTURE
      if (u_enableTextures != 0) {
        highp float lodQ = gl_FragCoord.w;
        highp float autoGradient = -1.0;
        #if defined(TEXTURE_PROJECTION) || (defined(TRIANGLE_PRIMITIVE) && (!defined(TRANSFORM_2D) || defined(TEXTURE_PLANE)))
          #ifdef TEXTURE_PLANE
            highp ivec2 subpixel = ivec2(floor(gePixelPosition() * 16.0));
            highp vec3 texcoord = texturePlaneSample(subpixel);
            #if defined(MIPMAPS) && !defined(TEXTURE_PROJECTION)
              lodQ = textureSpanQ(subpixel);
              highp vec2 gradient = vec2(max(abs(u_geTextureDx.xy), abs(u_geTextureDy.xy))) *
                u_geTextureScale.xy * u_textureCoordinateScale / 1024.0;
              autoGradient = max(gradient.x, gradient.y);
            #endif
          #else
            highp vec3 texcoord = perspectiveTextureSample(v_Texcoord.xyz);
          #endif
          #ifdef TEXTURE_PROJECTION
            highp vec2 uv = texcoord.z > 0.0 ? texcoord.xy * geReciprocal(texcoord.z) : vec2(1.0 - 1.0 / 65536.0);
          #else
            highp vec2 uv = texcoord.z > 0.0 ? texcoord.xy * geReciprocal(texcoord.z) : vec2(0.0);
            #ifdef TEXTURE_PLANE
              uv = uintBitsToFloat(floatBitsToUint(uv) & uvec2(0xffffff00u));
            #endif
          #endif
        #elif defined(SPRITE_TEXTURE_PLANE)
          highp vec2 uv = originalRasterSample(v_Texcoord).xy;
          if (v_SpriteTextureScale.x != 0.0) {
            highp ivec2 subpixel = ivec2(floor(gePixelPosition() * 16.0));
            if (v_SpriteTextureScale.z != 0.0) subpixel = subpixel.yx;
            highp uvec2 sum = uvec2(v_SpriteTexturePlane.xy) + uvec2(subpixel) * uvec2(v_SpriteTexturePlane.zw);
            uv = vec2(ivec2(sum) >> 14) * v_SpriteTextureScale.xy;
            uv = uintBitsToFloat(floatBitsToUint(uv) & uvec2(0xffffff00u));
            #ifdef MIPMAPS
              highp vec2 gradient = vec2(abs(v_SpriteTexturePlane.zw)) * v_SpriteTextureScale.xy * u_textureCoordinateScale / 1024.0;
              autoGradient = max(gradient.x, gradient.y);
            #endif
          }
        #elif defined(TRIANGLE_PRIMITIVE) || defined(THROUGH_SPRITE)
          highp vec2 uv = originalRasterSample(v_Texcoord).xy;
        #else
          highp vec2 uv = v_Texcoord.xy;
        #endif
        vec4 texel = sampleTexture(uv, lodQ, autoGradient);
        fragColor = u_enableColors != 0 ? combineTexture(fragColor, texel) : texel;
      }
    #endif
    #if defined(LIGHTING) || defined(IMMEDIATE)
      #if defined(TRIANGLE_PRIMITIVE) && !defined(FLAT_SHADING)
        highp vec3 specular = originalLinearSample(vec4(v_Specular, 0.0)).rgb;
        fragColor.rgb += floor(specular * 255.0 + 1.0 / 65536.0) / 255.0;
      #else
        fragColor.rgb += v_Specular;
      #endif
    #endif
    #ifdef FOG
      highp float fog = v_Fog * gl_FragCoord.w;
      #ifdef TRIANGLE_PRIMITIVE
        fog = originalLinearSample(vec4(v_Fog, 0.0, 0.0, 0.0)).x;
      #endif
      int factor = int(round(clamp(fog, 0.0, 1.0) * 255.0));
      highp ivec3 lit = ivec3(round(clamp(fragColor.rgb, 0.0, 1.0) * 255.0));
      highp ivec3 fogColor = ivec3(round(u_fogColor.rgb * 255.0));
      fragColor.rgb = vec3((lit * factor + fogColor * (255 - factor) + 255) >> 8) / 255.0;
    #endif
    #if defined(TEXTURE_PLANE) && !defined(TEXTURE_PROJECTION)
      highp ivec2 subpixel = ivec2(floor(gePixelPosition() * 16.0));
      if (!insideTextureTriangle(subpixel.x, subpixel.y)) discard;
    #endif
    #ifdef ALPHATEST
      int alpha = int(round(clamp(fragColor.a, 0.0, 1.0) * 255.0)) & alphaTestMask;
      int reference = alphaTestReference & alphaTestMask;
      if (alphaTestFunc == 0 ||
          (alphaTestFunc == 2 && alpha != reference) ||
          (alphaTestFunc == 3 && alpha == reference) ||
          (alphaTestFunc == 4 && alpha >= reference) ||
          (alphaTestFunc == 5 && alpha > reference) ||
          (alphaTestFunc == 6 && alpha <= reference) ||
          (alphaTestFunc == 7 && alpha < reference)) discard;
    #endif
    #ifdef CLEAR_MODE
      if (u_clearStencilBit != 0 && (int(round(clamp(fragColor.a, 0.0, 1.0) * 255.0)) & u_clearStencilBit) == 0) discard;
    #endif
    #ifdef FRAMEBUFFER_FEEDBACK
      highp ivec2 pixel = ivec2(gl_FragCoord.xy);
      highp ivec3 dest = ivec3(round(texelFetch(u_framebufferColor, pixel, 0).rgb * 255.0));
      int destAlpha = 0;
      if (u_blendReadsStencil) {
        destAlpha = int(round(texelFetch(u_framebufferStencil, pixel, 0).r * 255.0));
        if (u_framebufferFormat == 1) destAlpha = destAlpha == 0 ? 0 : 255;
        if (u_framebufferFormat == 2) destAlpha |= destAlpha >> 4;
      }
      highp ivec4 source = ivec4(round(clamp(fragColor, 0.0, 1.0) * 255.0));
      highp ivec3 rgb = u_blendMode.z < 0 ? source.rgb : blendFramebuffer(source, dest, destAlpha);
    #endif
    #ifdef DITHERING
      highp ivec2 cell = ivec2(floor(gePixelPosition())) & 3;
      int nibble = (u_geDitherMatrix[cell.y] >> (cell.x * 4)) & 15;
      int dither = nibble < 8 ? nibble : nibble - 16;
      #ifdef FRAMEBUFFER_FEEDBACK
        rgb += dither;
      #else
        fragColor.rgb += float(dither) / 255.0;
      #endif
    #endif
    #ifdef FRAMEBUFFER_FEEDBACK
      rgb = logicColor(clamp(rgb, ivec3(0), ivec3(255)), dest);
      fragColor.rgb = vec3(((rgb & ~u_colorWriteMask) | (dest & u_colorWriteMask)) & 255) / 255.0;
    #endif
    if (u_framebufferFormat < 3) {
      highp ivec3 rgb = ivec3(round(clamp(fragColor.rgb, 0.0, 1.0) * 255.0));
      if (u_framebufferFormat == 2) {
        rgb = (rgb >> 4) * 17;
      } else {
        highp ivec3 bits = u_framebufferFormat == 0 ? ivec3(5, 6, 5) : ivec3(5);
        rgb = ((rgb >> (8 - bits)) << (8 - bits)) | (rgb >> bits);
      }
      fragColor.rgb = vec3(rgb) / 255.0;
    }
  #endif
}
`

//language=glsl
export const shader_vert = `
//#extension GL_ARB_gpu_shader_fp64 : enable
//#pragma optionNV(fastmath off)
//#pragma optionNV(fastprecision off)

precision mediump float;

uniform highp mat4 u_modelViewProjMatrix;
#ifndef TRANSFORM_2D
  uniform vec2 u_viewportSign;
  uniform highp vec4 u_geFramebufferViewport;
  uniform int u_geDepthClamp;
#endif

#ifdef PROJECTED_SPRITE
  in highp vec4 vPosition;
  uniform highp vec4 u_spriteViewport;
  #if defined(LIGHTING) || defined(GE_DEPTH) || defined(FOG)
    in highp vec4 vSpriteSourcePosition;
  #endif
#else
  in highp vec4 vPosition;
#endif

#ifdef GE_DEPTH
  out highp float v_geDepth;
#endif
#if defined(TRIANGLE_PRIMITIVE) && defined(TEXTURE_PLANE) && !defined(TEXTURE_PROJECTION)
  uniform highp ivec3 u_geTextureVertexIds;
  uniform highp vec3 u_geTextureVertexX;
  uniform highp vec3 u_geTextureVertexY;
  uniform highp vec3 u_geRasterExpansion;

  highp vec2 geTextureVertexPosition() {
    int vertex = gl_VertexID == u_geTextureVertexIds.x ? 0 : gl_VertexID == u_geTextureVertexIds.y ? 1 : 2;
    highp vec2 screen = vec2(u_geTextureVertexX[vertex], u_geTextureVertexY[vertex]);
    highp vec2 center = vec2(dot(u_geTextureVertexX, vec3(1.0 / 3.0)), dot(u_geTextureVertexY, vec3(1.0 / 3.0)));
    return screen + (screen - center) * u_geRasterExpansion.z;
  }
#endif
#if !defined(TRANSFORM_2D) && (defined(GE_DEPTH) || defined(TRIANGLE_PRIMITIVE) || defined(POINT_PRIMITIVE) || defined(LIGHTING))
    ${geReciprocalShader}

    highp float truncateFloat24(highp float value) {
      return uintBitsToFloat(floatBitsToUint(value) & 0xffffff00u);
    }

    highp vec4 floatExponent(highp vec4 value) {
      return vec4((floatBitsToUint(value) >> 23u) & uvec4(255u)) - 127.0;
    }

    highp float geMatrixRow(highp vec4 position, highp vec4 row) {
      highp vec4 exponent = floatExponent(position) + floatExponent(row);
      exponent = mix(vec4(-256.0), exponent, notEqual(position * row, vec4(0.0)));
      highp float largest = max(max(exponent.x, exponent.y), max(exponent.z, exponent.w));
      highp float weight = exp2(largest - 15.0);
      if (weight == 0.0 || isinf(weight)) return truncateFloat24(dot(position, row));
      highp vec4 left = uintBitsToFloat(floatBitsToUint(position) & uvec4(0xffffff00u));
      highp vec4 right = uintBitsToFloat(floatBitsToUint(row) & uvec4(0xffffff00u));
      highp vec4 terms = trunc(left * right / weight);
      return truncateFloat24((terms.x + terms.y + terms.z + terms.w) * weight);
    }

    highp float geViewportCoordinate(highp float coordinate, highp float reciprocalW, highp float scale, highp float center) {
      highp float scaled = truncateFloat24(truncateFloat24(coordinate * reciprocalW) * scale);
      highp float largest = max(abs(scaled), abs(center));
      if (largest == 0.0 || isinf(largest)) return scaled + center;
      highp float weight = exp2(float(int((floatBitsToUint(largest) >> 23u) & 255u) - 142));
      if (weight == 0.0) return scaled + center;
      return (trunc(scaled / weight) + trunc(center / weight)) * weight;
    }
  #ifdef GE_DEPTH
    uniform highp vec2 u_geDepthViewport;
    highp float transformedDepth(highp vec4 position) {
      highp mat4 rows = transpose(u_modelViewProjMatrix);
      highp float w = geMatrixRow(position, rows[3]);
      highp float z = geMatrixRow(position, rows[2]);
      highp float depth = floor(geViewportCoordinate(z, geReciprocal(w), u_geDepthViewport.x, u_geDepthViewport.y));
      return u_geDepthClamp == 1 ? clamp(depth, 0.0, 65535.0) : depth;
    }
  #endif
  #if defined(TRIANGLE_PRIMITIVE) || defined(POINT_PRIMITIVE)
    uniform highp vec4 u_geVertexViewport;
    highp vec2 geVertexPosition(highp vec4 position, highp vec2 fallback) {
      #if defined(TRIANGLE_PRIMITIVE) && defined(TEXTURE_PLANE) && !defined(TEXTURE_PROJECTION)
        return geTextureVertexPosition();
      #else
        highp mat4 rows = transpose(u_modelViewProjMatrix);
        highp float w = geMatrixRow(position, rows[3]);
        highp vec2 scale = u_geVertexViewport.xy;
        if (!(w > 0.0) || any(equal(scale, vec2(0.0)))) return fallback;
        highp float reciprocalW = geReciprocal(w);
        highp vec2 center = u_geVertexViewport.zw;
        highp vec2 screen = vec2(geViewportCoordinate(geMatrixRow(position, rows[0]), reciprocalW, scale.x, center.x),
                                geViewportCoordinate(geMatrixRow(position, rows[1]), reciprocalW, scale.y, center.y));
        screen = floor(screen * 16.0) / 16.0;
        return (screen - center) * vec2(1.0, -1.0) / abs(scale);
      #endif
    }
  #endif
#endif

uniform int u_enableSkinning;
#ifdef POINT_PRIMITIVE
  uniform highp vec3 u_pointViewport;
#endif
#ifdef SPRITE_TEXTURE_PLANE
  in highp ivec4 vSpriteTexturePlane;
  in highp vec3 vSpriteTextureScale;
  flat out highp ivec4 v_SpriteTexturePlane;
  flat out highp vec3 v_SpriteTextureScale;
#endif
#if defined(TRIANGLE_PRIMITIVE) || defined(LINE_PRIMITIVE) || defined(THROUGH_SPRITE)
  uniform highp vec4 u_rasterEdgeBias;
#endif

#define TYPE_VOID 0
#define TYPE_BYTE 1
#define TYPE_SHORT 2
#define TYPE_FLOAT 3

#define COLOR_VOID 0
#define COLOR_5650 4
#define COLOR_5551 5
#define COLOR_4444 6
#define COLOR_8888 7

#ifdef VERTEX_COLOR
  in highp vec4 vColor;
#endif

#ifdef IMMEDIATE
  in highp vec4 vImmediateColorFog;
  #ifdef FLAT_SHADING
    flat
  #endif
  out highp vec3 v_Specular;
#endif

#if defined(VERTEX_COLOR) || defined(LIGHTING)
  #ifdef FLAT_SHADING
  flat
  #endif
  out highp vec4 v_Color;
#endif

#ifdef FOG
  uniform highp vec2 u_fog;
  out highp float v_Fog;
#endif

#if defined(LIGHTING) || defined(ENVIRONMENT_MAP) || defined(FOG)
  uniform highp mat4 u_worldMatrix;
  uniform highp mat4 u_viewMatrix;
#endif

#if defined(LIGHTING) || defined(ENVIRONMENT_MAP)
  struct Light {
    highp vec4 position;
    highp vec4 spotDirection;
    highp vec4 attenuation;
    vec4 ambient;
    vec4 diffuse;
    vec4 specular;
  };
  uniform Light u_lights[4];
#endif

#if defined(LIGHTING) || defined(ENVIRONMENT_MAP) || defined(TEXTURE_PROJECTION)
  uniform int u_reverseNormal;
  #if !defined(PROJECTED_SPRITE) && !defined(VERTEX_NORMAL)
    uniform highp vec3 u_carriedNormal;
  #endif

  highp vec3 unitVector(highp vec3 direction) {
    highp float squared = dot(direction, direction);
    return squared > 0.0 ? direction * inversesqrt(squared) : vec3(0.0);
  }
#endif

#ifdef LIGHTING
  const highp ivec2 reciprocalSqrtSegment[256] = ivec2[](${geReciprocalSqrtTable.map(([base, slope]) => `ivec2(${base}, ${slope})`).join(', ')});

  highp float geReciprocalSqrt(highp float value) {
    highp uint bits = floatBitsToUint(value);
    highp int exponent = int((bits >> 23u) & 255u) - 127;
    if (exponent == -127 || exponent == 128) return inversesqrt(value);
    highp uint mantissa = (bits >> 8u) & 32767u;
    highp ivec2 segment = reciprocalSqrtSegment[((exponent & 1) << 7) | int(mantissa >> 8u)];
    highp int reciprocal = (64 * segment.x + 63 + segment.y * int(mantissa & 255u)) >> 7;
    return float(reciprocal) * exp2(float(-16 - (exponent >> 1)));
  }

  uniform vec4 u_globalAmbient;
  uniform vec4 u_materialAmbient;
  uniform vec4 u_materialDiffuse;
  uniform vec4 u_materialSpecular;
  uniform vec4 u_materialEmissive;
  uniform highp float u_specularPower;
  uniform int u_materialUpdate;
  uniform int u_separateSpecular;
  #ifdef FLAT_SHADING
  flat
  #endif
  out highp vec3 v_Specular;

  highp float lightPower(highp float base, highp float exponent) {
    if ((floatBitsToUint(exponent) & 0x80000000u) != 0u || exponent == 0.0) return 1.0;
    if (!(base > 0.0)) return 0.0;
    // The GE saturates the exponent below 512 and truncates its mantissa to four bits.
    if (exponent >= 512.0 || isnan(exponent)) exponent = 496.0;
    highp float power = uintBitsToFloat(floatBitsToUint(exponent) & 0xfff80000u);
    // The logarithm and its inverse are linear between powers of two.
    highp int floatOne = 0x3f800000;
    highp float linearLog = float(int(floatBitsToUint(min(base, 1.0))) - floatOne) / 8388608.0;
    highp float value = linearLog * power;
    return exp2(floor(value)) * (1.0 + fract(value));
  }

  highp ivec4 lightColorProduct(vec4 light, vec4 material) {
    highp ivec4 lightBytes = ivec4(round(light * 255.0));
    highp ivec4 materialBytes = ivec4(round(material * 255.0));
    return ((2 * lightBytes + 1) * (2 * materialBytes + 1)) >> 10;
  }

  highp ivec3 scaleLight(highp ivec3 color, highp float factor) {
    // The light intensity, distance attenuation, and spot factor each round separately.
    highp int light = int(clamp(factor, 0.0, 1.0) * 256.0);
    return ((2 * color + 1) * (2 * light + 1)) >> 10;
  }

  highp vec3 spotDirection(highp vec3 direction) {
    highp uvec3 bits = floatBitsToUint(direction);
    bvec3 saturated = equal(bits & uvec3(0x7f800000u), uvec3(0x7f800000u));
    if (any(saturated)) {
      // Infinite or NaN components dominate the normalized direction with their original sign.
      highp vec3 signs = uintBitsToFloat((bits & uvec3(0x80000000u)) | uvec3(0x3f800000u));
      direction = mix(vec3(0.0), signs, saturated);
    }
    return direction;
  }

  highp vec3 geFloat24(highp vec3 value) {
    return uintBitsToFloat(floatBitsToUint(value) & uvec3(0xffffff00u));
  }

  highp float lightDot(highp vec3 left, highp vec3 right) {
    highp ivec3 leftExponents = ivec3((floatBitsToUint(left) >> 23u) & uvec3(255u));
    highp ivec3 rightExponents = ivec3((floatBitsToUint(right) >> 23u) & uvec3(255u));
    highp vec3 exponents = mix(vec3(-256.0), vec3(leftExponents + rightExponents - 254),
        greaterThan(min(leftExponents, rightExponents), ivec3(0)));
    highp float exponent = max(exponents.x, max(exponents.y, exponents.z));
    // The GE aligns the component products to the precision of the largest term.
    highp float weight = exp2(exponent - 15.0);
    if (!(weight > 0.0) || isinf(weight)) return dot(left, right);
    highp vec3 terms = trunc(geFloat24(left) * geFloat24(right) / weight);
    highp float sum = (terms.x + terms.y + terms.z) * weight;
    return uintBitsToFloat(floatBitsToUint(sum) & 0xffffff00u);
  }

  highp vec3 lightDirection(highp vec3 delta) {
    highp float lengthSquared = lightDot(delta, delta);
    return lengthSquared > 0.0 ? geFloat24(delta * geReciprocalSqrt(lengthSquared)) : vec3(0.0, 0.0, 1.0);
  }

  highp float lightDistance(highp float squaredLength) {
    highp uint bits = floatBitsToUint(sqrt(squaredLength)) & 0xffffff00u;
    highp float distance = uintBitsToFloat(bits);
    highp float leading = uintBitsToFloat(bits & 0x7f800000u);
    highp float remainder = distance - leading;
    // Test the remainder separately so float32 rounding cannot advance a 24-bit distance across its boundary.
    if (squaredLength - leading * leading < remainder * (2.0 * leading + remainder)) {
      distance = uintBitsToFloat(bits - 256u);
    }
    return distance;
  }

  highp vec3 lightOffset(highp vec3 position, highp vec3 lightPosition) {
    // Subtract the translation before multiplying the vertex by the linear part of the world matrix.
    highp vec3 translation = u_worldMatrix[3].xyz;
    highp vec3 exponent = max(floatExponent(vec4(lightPosition, 0.0)), floatExponent(vec4(translation, 0.0))).xyz;
    highp vec3 weight = exp2(max(vec3(-126.0), exponent - 15.0));
    highp vec3 offset = geFloat24((trunc(lightPosition / weight) - trunc(translation / weight)) * weight);
    highp mat4 rows = transpose(u_worldMatrix);
    highp vec4 source = vec4(position, 1.0);
    return vec3(geMatrixRow(source, vec4(-rows[0].xyz, offset.x)), geMatrixRow(source, vec4(-rows[1].xyz, offset.y)),
      geMatrixRow(source, vec4(-rows[2].xyz, offset.z)));
  }

  void applyLighting(highp vec3 position, highp vec3 normal, highp vec3 viewDirection) {
    highp mat4 rows = transpose(u_worldMatrix);
    highp vec4 sourceNormal = vec4(normal, 0.0);
    normal = vec3(geMatrixRow(sourceNormal, rows[0]), geMatrixRow(sourceNormal, rows[1]),
                  geMatrixRow(sourceNormal, rows[2]));
    highp float lengthSquared = lightDot(normal, normal);
    highp float normalReciprocal = 1.0;
    if (lengthSquared > 0.0) normalReciprocal = geReciprocalSqrt(lengthSquared);
    else normal = vec3(0.0, 0.0, 1.0);
    vec4 vertexColor = u_materialAmbient;
    #ifdef VERTEX_COLOR
      vertexColor = v_Color;
    #endif
    vec4 ambient = (u_materialUpdate & 1) != 0 ? vertexColor : u_materialAmbient;
    vec4 diffuse = (u_materialUpdate & 2) != 0 ? vertexColor : u_materialDiffuse;
    vec4 specular = (u_materialUpdate & 4) != 0 ? vertexColor : u_materialSpecular;
    highp ivec4 primary = lightColorProduct(u_globalAmbient, ambient);
    primary.rgb += ivec3(round(u_materialEmissive.rgb * 255.0));
    highp ivec3 secondary = ivec3(0);
    for (int i = 0; i < 4; i++) {
      Light light = u_lights[i];
      if (light.ambient.w == 0.0) continue;
      float type = light.position.w;
      highp vec3 delta = type == 0.0 ? light.position.xyz : lightOffset(position, light.position.xyz);
      highp vec3 direction = lightDirection(delta);
      highp float attenuation = 1.0;
      highp float spot = 1.0;
      if (type != 0.0) {
        delta = geFloat24(delta);
        highp float squaredDistance = dot(delta, delta);
        highp float squaredLength = lightDot(delta, delta);
        highp float distance = lightDistance(squaredLength);
        highp float factor = dot(light.attenuation.xyz, vec3(1.0, distance, squaredDistance));
        attenuation = factor > 0.0 ? min(1.0, 1.0 / factor) : 0.0;
        direction = squaredLength > 0.0 ? geFloat24(delta * geReciprocalSqrt(squaredLength)) : vec3(0.0, 0.0, 1.0);
      }
      if (type >= 2.0) {
        highp vec3 spotVec = spotDirection(light.spotDirection.xyz);
        highp float spotLength = lightDot(spotVec, spotVec);
        highp float cosine = spotLength > 0.0 ? truncateFloat24(lightDot(direction, spotVec) * geReciprocalSqrt(spotLength)) : 0.0;
        highp float cutoff = light.spotDirection.w;
        if (isnan(cutoff) && (floatBitsToUint(cutoff) & 0x80000000u) != 0u) cutoff = 0.0;
        spot = cosine >= cutoff ? lightPower(cosine, light.attenuation.w) : 0.0;
      }
      highp float facing = truncateFloat24(lightDot(normal, direction) * normalReciprocal);
      highp float lambert = max(0.0, facing);
      if (light.diffuse.w == 2.0) lambert = lightPower(lambert, u_specularPower);
      highp ivec3 ambientColor = lightColorProduct(light.ambient, ambient).rgb;
      highp ivec3 diffuseColor = scaleLight(lightColorProduct(light.diffuse, diffuse).rgb, lambert);
      primary.rgb += scaleLight(scaleLight(ambientColor, attenuation), spot);
      primary.rgb += scaleLight(scaleLight(diffuseColor, attenuation), spot);
      if (light.diffuse.w == 1.0 && facing >= 0.0) {
        highp float highlight = truncateFloat24(lightDot(normal, lightDirection(direction + viewDirection)) * normalReciprocal);
        highp ivec3 specularColor = scaleLight(lightColorProduct(light.specular, specular).rgb, lightPower(highlight, u_specularPower));
        secondary += scaleLight(scaleLight(specularColor, attenuation), spot);
      }
    }
    if (u_separateSpecular == 0) primary.rgb += secondary;
    v_Color = vec4(clamp(primary, ivec4(0), ivec4(255))) / 255.0;
    v_Specular = u_separateSpecular == 0 ? vec3(0.0) : vec3(clamp(secondary, ivec3(0), ivec3(255))) / 255.0;
  }
#endif

#ifdef ENVIRONMENT_MAP
  uniform int u_shadeU;
  uniform int u_shadeV;
  float shadeCoordinate(int index, highp vec3 position, vec3 normal, vec3 viewDirection) {
    Light light = u_lights[index];
    vec3 direction = unitVector(light.position.xyz - (light.position.w == 0.0 ? vec3(0.0) : position));
    if (light.diffuse.w == 1.0) direction = unitVector(direction + viewDirection);
    return 0.5 * (dot(direction, normal) + 1.0);
  }
#endif

#ifdef VERTEX_TEXTURE
  #ifdef TEXTURE_PROJECTION
    uniform highp mat4 u_texMatrix;
  #else
    uniform mat4 u_texMatrix;
  #endif
  in highp vec4 vTexcoord;
  out highp vec4 v_Texcoord;
#endif

#ifdef TEXTURE_PROJECTION
  uniform int u_textureProjectionMode;
#endif

#if defined(VERTEX_NORMAL) || (defined(PROJECTED_SPRITE) && defined(LIGHTING))
  in highp vec4 vNormal;
#endif

#if (VERTEX_SKINNING >= 1)
  uniform mat4 matrixBone0;
  uniform mat4 matrixBone1;
  uniform mat4 matrixBone2;
  uniform mat4 matrixBone3;
  uniform mat4 matrixBone4;
  uniform mat4 matrixBone5;
  uniform mat4 matrixBone6;
  uniform mat4 matrixBone7;

  in vec4 vertexWeight1;
  in vec4 vertexWeight2;

  mat4 getMatrixBone(int index) {
    if (index == 0) return matrixBone0;
    if (index == 1) return matrixBone1;
    if (index == 2) return matrixBone2;
    if (index == 3) return matrixBone3;
    if (index == 4) return matrixBone4;
    if (index == 5) return matrixBone5;
    if (index == 6) return matrixBone6;
    return matrixBone7;
  }

  
  float _getVertexWeight(int index) {
    if (index == 0) return vertexWeight1.x;
    if (index == 1) return vertexWeight1.y;
    if (index == 2) return vertexWeight1.z;
    if (index == 3) return vertexWeight1.w;
    if (index == 4) return vertexWeight2.x;
    if (index == 5) return vertexWeight2.y;
    if (index == 6) return vertexWeight2.z;
    if (index == 7) return vertexWeight2.w;
    return 0.0;
  }
  
  float getVertexWeight(int index) {
    float weight = _getVertexWeight(index);
    
    #if VERTEX_WEIGHT == TYPE_BYTE
    weight /= 128.0;
    #elif VERTEX_WEIGHT == TYPE_SHORT
    weight /= 32768.0;
    #endif

    return weight;
  }

  vec4 performSkinning(vec4 vertexIn) {
    vec4 vertexOut = vec4(0.0, 0.0, 0.0, 0.0);
  
    float totalWeight = 0.0;
    for (int n = 0; n < VERTEX_SKINNING; n++) totalWeight += (getVertexWeight(n));
    for (int n = 0; n < VERTEX_SKINNING; n++) vertexOut += (getMatrixBone(n) * (getVertexWeight(n)) / totalWeight) * vertexIn;

    return vertexOut;
  }

  //vec4 prepareNormal(vec4 normal) {
  //  return hasReversedNormal ? -normal : normal;
  //}
#endif

#ifdef VERTEX_COLOR

void DecodeColor5650(inout highp vec4 C)
{
    int packedBits = int(C.x);
    int rBits = packedBits - (packedBits / 32 * 32);
    int gBits = (packedBits / 32) - (packedBits / 32 / 64 * 64);
    int bBits = packedBits / 2048;
    C.r = float((rBits * 8) + (rBits /  4));
    C.g = float((gBits * 4) + (gBits / 16));
    C.b = float((bBits * 8) + (bBits /  4));
    C.a = 1.0;
    C.rgb /= 255.0;
}

void DecodeColor5551(inout highp vec4 C)
{
    int packedBits = int(C.x);
    int rBits = packedBits - (packedBits / 32 * 32);
    int gBits = (packedBits / 32) - (packedBits / 32 / 32 * 32);
    int bBits = (packedBits / 1024) - (packedBits / 1024 / 32 * 32);
    C.r = float((rBits * 8) + (rBits / 4));
    C.g = float((gBits * 8) + (gBits / 4));
    C.b = float((bBits * 8) + (bBits / 4));
    C.a = float(packedBits / 32768);
    C.rgb /= 255.0;
}
void DecodeColor4444(inout highp vec4 C)
{
    int packedBits = int(C.x);
    int rBits = packedBits - (packedBits / 16 * 16);
    int gBits = (packedBits / 16) - (packedBits / 16 / 16 * 16);
    int bBits = (packedBits / 256) - (packedBits / 256 / 16 * 16);
    int aBits = packedBits / 4096;
    C.r = float((rBits * 16) + rBits);
    C.g = float((gBits * 16) + gBits);
    C.b = float((bBits * 16) + bBits);
    C.a = float((aBits * 16) + aBits);
    C /= 255.0;
}
#endif

void main() {
  gl_PointSize = 1.0;
  #ifdef SPRITE_TEXTURE_PLANE
    v_SpriteTexturePlane = vSpriteTexturePlane;
    v_SpriteTextureScale = vSpriteTextureScale;
  #endif
  #ifdef VERTEX_COLOR
    v_Color = vColor;
    #ifdef OPTIMIZED
      #if VERTEX_COLOR == COLOR_5650
      DecodeColor5650(v_Color);
      #elif VERTEX_COLOR == COLOR_5551
      DecodeColor5551(v_Color);
      #elif VERTEX_COLOR == COLOR_4444
      DecodeColor4444(v_Color);
      #elif VERTEX_COLOR == COLOR_8888
      v_Color /= vec4(255.0);
      #endif
    #endif
  #endif
  
  #ifdef VERTEX_TEXTURE
    #if defined(PROJECTED_SPRITE) && defined(TEXTURE_PROJECTION)
    v_Texcoord = vTexcoord;
    #else
    highp vec4 tcoord = vTexcoord;
    tcoord.xy = mix(tcoord.xy, vec2(0.0), bvec2(isnan(tcoord.x) || isinf(tcoord.x), isnan(tcoord.y) || isinf(tcoord.y)));
    #if VERTEX_TEXTURE == TYPE_BYTE
      tcoord.xy /= 128.0;
    #elif VERTEX_TEXTURE == TYPE_SHORT && !defined(TRANSFORM_2D)
      tcoord.xy /= vec2(32768.0);
    #endif
    #ifndef TEXTURE_PROJECTION
      v_Texcoord = u_texMatrix * tcoord;
    #endif
    #endif
  #endif

  #ifdef PROJECTED_SPRITE
    gl_Position = vPosition;
    gl_Position.xy = vPosition.xy * u_spriteViewport.xy + u_spriteViewport.zw;
    #if defined(LIGHTING) || defined(GE_DEPTH) || defined(FOG)
      highp vec4 pos = vSpriteSourcePosition;
    #endif
  #else
    highp vec4 pos = vPosition;
    #ifdef TRANSFORM_2D
      #if VERTEX_POSITION == TYPE_BYTE
      pos.xyz = vec3(0.0);
      #elif VERTEX_POSITION == TYPE_SHORT
      // The PSP treats only Z as unsigned in a through-mode short position.
      if (pos.z < 0.0) pos.z += 65536.0;
      #elif VERTEX_POSITION == TYPE_FLOAT
      // Through-mode float depth is truncated and clamped to the unsigned depth buffer.
      pos.z = pos.z > 0.0 ? trunc(min(pos.z, 65535.0)) : 0.0;
      #endif
      #ifdef POINT_PRIMITIVE
      pos.xy = floor(pos.xy) + 0.5;
      #elif VERTEX_POSITION == TYPE_FLOAT
      pos.xy = trunc(pos.xy * 16.0) / 16.0;
      #endif
    #else
      #if VERTEX_POSITION == TYPE_BYTE
      pos.xyz /= vec3(128.0);
      #elif VERTEX_POSITION == TYPE_SHORT
      pos.xyz /= vec3(32768.0);
      #endif
    #endif

    #if (VERTEX_SKINNING >= 1)
      if (u_enableSkinning != 0) {
        pos = performSkinning(pos);
      }
    #endif

    gl_Position = u_modelViewProjMatrix * pos;
    #ifdef TRANSFORM_2D
      #if defined(TRIANGLE_PRIMITIVE) && defined(TEXTURE_PLANE) && !defined(TEXTURE_PROJECTION)
        gl_Position.xy = geTextureVertexPosition() * gl_Position.w;
      #endif
    #else
      if (u_geDepthClamp == 1 && gl_Position.w < 0.0 && gl_Position.z == -gl_Position.w) gl_Position *= -1.0;
      gl_Position.xy *= u_viewportSign;
      #if defined(TRIANGLE_PRIMITIVE) || defined(POINT_PRIMITIVE)
        if (gl_Position.w > 0.0) gl_Position.xy = geVertexPosition(pos, gl_Position.xy / gl_Position.w) * gl_Position.w;
      #endif
    #endif
    #if defined(TRIANGLE_PRIMITIVE) || defined(LINE_PRIMITIVE) || defined(THROUGH_SPRITE)
      // The GE includes the top edge of a triangle or rectangle and the right edge of a vertical line.
      gl_Position.xy += gl_Position.w * u_rasterEdgeBias.xy;
    #endif
    #ifdef POINT_PRIMITIVE
      gl_PointSize = u_pointViewport.z;
      #ifndef TRANSFORM_2D
        // Quantize the GE's subpixel coordinates before selecting the pixel center for WebGL.
        highp vec2 flips = vec2(2.0, -2.0);
        highp vec2 viewport = u_pointViewport.xy;
        highp vec2 screen = (gl_Position.xy / (flips * gl_Position.w) + 0.5) * viewport;
        highp vec2 subpixel = floor(screen * 16.0 + 0.5) / 16.0;
        highp vec2 center = floor(subpixel) + 0.5;
        gl_Position.xy = (center / viewport - 0.5) * flips * gl_Position.w;
      #endif
    #endif

  #endif
  #ifndef TRANSFORM_2D
    #ifndef PROJECTED_SPRITE
      gl_Position.xy = gl_Position.xy * u_geFramebufferViewport.xy + gl_Position.w * u_geFramebufferViewport.zw;
    #endif
    // Preserve the near-plane intersection while leaving far-depth handling to the GE depth calculation.
    if (u_geDepthClamp >= 0) {
      gl_Position.z = u_geDepthClamp == 1 ? (gl_Position.z + gl_Position.w) / 256.0 - gl_Position.w : 0.0;
    }
  #endif
  #ifdef GE_DEPTH
    #ifdef TRANSFORM_2D
      v_geDepth = pos.z;
    #else
      v_geDepth = transformedDepth(pos) * gl_Position.w;
    #endif
  #endif
  #if defined(LIGHTING) || defined(ENVIRONMENT_MAP) || defined(FOG)
    highp vec4 worldPosition = u_worldMatrix * pos;
  #endif
  #ifdef FOG
    #ifdef IMMEDIATE
      v_Fog = vImmediateColorFog.a / 255.0;
    #else
      highp float viewZ = (u_viewMatrix * worldPosition).z;
      highp float fogDepth = uintBitsToFloat(floatBitsToUint(viewZ + u_fog.x) & 0xffffff00u);
      highp float fog = (fogDepth == 0.0 || u_fog.y == 0.0) ? 0.0 : fogDepth * u_fog.y;
      highp uint fogBits = floatBitsToUint(fog);
      highp float factor = (fogBits & 0x80000000u) != 0u ? 0.0 :
        (fogBits >= 0x3f800000u ? 255.0 : min(255.0, floor(256.0 * fog)));
      v_Fog = factor / 255.0;
    #endif
    // Cancel WebGL's perspective correction so the GE factor interpolates in screen coordinates.
    v_Fog *= gl_Position.w;
  #endif
  #ifdef IMMEDIATE
    v_Specular = vImmediateColorFog.rgb / 255.0;
  #endif
  #if defined(LIGHTING) || defined(ENVIRONMENT_MAP) || (defined(TEXTURE_PROJECTION) && !defined(PROJECTED_SPRITE))
    #ifdef PROJECTED_SPRITE
      highp vec3 normal = vNormal.xyz;
    #elif defined(VERTEX_NORMAL)
      highp vec3 normal = vNormal.xyz;
      #if VERTEX_NORMAL == TYPE_BYTE
        normal /= 128.0;
      #elif VERTEX_NORMAL == TYPE_SHORT
        normal /= 32768.0;
      #endif
      #if VERTEX_SKINNING >= 1
        if (u_enableSkinning != 0) normal = performSkinning(vec4(normal, 0.0)).xyz;
      #endif
    #else
      highp vec3 normal = u_carriedNormal;
    #endif
    if (u_reverseNormal != 0) normal = -normal;
  #endif
  #if defined(TEXTURE_PROJECTION) && !defined(PROJECTED_SPRITE)
    highp vec3 texSource = pos.xyz;
    if (u_textureProjectionMode == 1) texSource = vec3(tcoord.xy, 0.0);
    else if (u_textureProjectionMode == 2) texSource = unitVector(normal);
    else if (u_textureProjectionMode == 3) texSource = normal;
    v_Texcoord = u_texMatrix * vec4(texSource, 1.0);
  #endif
  #if defined(LIGHTING) || defined(ENVIRONMENT_MAP)
    vec3 viewDirection = unitVector(vec3(u_viewMatrix[0].z, u_viewMatrix[1].z, u_viewMatrix[2].z));

    #ifdef LIGHTING
      applyLighting(pos.xyz, normal, viewDirection);
    #endif
    #ifdef ENVIRONMENT_MAP
      normal = unitVector(mat3(u_worldMatrix) * normal);
      v_Texcoord = vec4(shadeCoordinate(u_shadeU, worldPosition.xyz, normal, viewDirection),
                       shadeCoordinate(u_shadeV, worldPosition.xyz, normal, viewDirection), 0.0, 1.0);
    #endif
  #endif
  #if defined(VERTEX_TEXTURE) && defined(TRIANGLE_PRIMITIVE) && !defined(TRANSFORM_2D) && !defined(TEXTURE_PROJECTION)
    highp float clipW = geMatrixRow(pos, transpose(u_modelViewProjMatrix)[3]);
    highp float q = geReciprocal(clipW);
    highp vec2 uv = uintBitsToFloat(floatBitsToUint(v_Texcoord.xy) & uvec2(0xffffff00u));
    highp vec2 st = uintBitsToFloat(floatBitsToUint(uv * q) & uvec2(0xffffff00u));
    v_Texcoord = vec4(st, q, 0.0) * gl_Position.w;
  #endif
  #if defined(TRIANGLE_PRIMITIVE) && !defined(FLAT_SHADING)
    #if defined(VERTEX_COLOR) || defined(LIGHTING)
      v_Color *= gl_Position.w;
    #endif
    #if defined(LIGHTING) || defined(IMMEDIATE)
      v_Specular *= gl_Position.w;
    #endif
  #endif
}
`
