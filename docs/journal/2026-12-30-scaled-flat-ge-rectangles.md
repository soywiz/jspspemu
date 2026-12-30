# Draw uniform GE rectangles without expanding them into scaled points

## Problem

The 4× Attica replay in Chains of Olympus briefly draws a fogged, translucent fan spanning the PSP screen. The exact GE rasterizer produced 130,560 guest points. WebGPU then drew 16 host points per guest point, for 2,088,960 point primitives. The traced draw covered every PSP pixel once and had uniform projected color, depth and fog. Other draws in the same pass still used the general renderer.

## Change

The scaled fast renderer recognizes two software rasterized triangles with uniform attributes that cover a rectangle and share a diagonal. It selects the integer edges of the rectangle comprising the covered PSP pixels, applies the original integer fog formula once, and draws two triangles in through mode. It preserves the render pipeline blend state and the original scissor. The existing rasterization continues to handle depth-tested, non-uniform, overlapping and precise draws. The fog and coverage checks follow the repository's GE reference rasterizer. [PPSSPP software rasterizer](https://raw.githubusercontent.com/hrydgard/ppsspp/master/GPU/Software/Rasterizer.cpp)

## Verification

- The build, 1,575 unit tests, 14 server tests, 85 WebGPU edge tests and two PSP primitive fixtures with Wasm passed.

- A unit test compares the covered native pixels and uniform fog color for both diagonals. It checks fallback for depth, overlapping triangles, varying color and varying fog.
- The WebGPU fixture compares 18,432 pixels of a fractional projected rectangle with the scaled point path, including the translucent blend, fog and outside pixels. With the optimization disabled, the regression observed a point list where it expected two triangles.
- At 4×, the sampled passes containing the expanded fan dropped from 5.39–6.98 ms to 1.01–1.19 ms in headless WebKit. Two 600-vblank replays averaged 41.36 and 45.45 FPS for the control and 42.39 and 45.58 FPS after the change. The optimized passes remove a localized GPU cost. The replays leave sustained 60 FPS open.
- The replay used the same saved fight, Wasm, native-size textures and no FSR, FXAA or frame generation. It reported zero JavaScript dynarec compilations, zero Wasm failures and no WebGPU validation errors.

## Execution metadata

- Date 2026-12-30
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
