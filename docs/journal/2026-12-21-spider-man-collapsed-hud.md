# Keep collapsed HUD panels invisible at higher render scales

## Problem

The opening fight of Spider-Man 3 had two thin vertical lines through the scene. The bottom one crossed the carpet. Both disappeared when switching from 4× to 1×. Suppressing the last group of HUD draws or all short-coordinate draws with an 8 × 8 texture also removed useful parts of the HUD, so neither makes a safe filter.

## Investigation

The bottom panel used a four-vertex triangle strip. Its projected width tapered from x = 239.5–240.5 to 239.5625–240.4375 between y = 213.1875 and 230.8125. Neither triangle covers a native sample. Extra sample locations at higher resolutions make the remnant visible.

PPSSPP cde820c places the sample halfway through a pixel in `GPU/Software/Rasterizer.cpp`. Jpcsp 00ac4d6 uses floating-point barycentric weights and an x bias in `PrimitiveState.computeTriangleWeights`. The PSP edge rules in our own `geTriangleSetup` already account for which side owns a boundary.

## Change and risk

In `src/core/gpu/webgpu/driver.ts`, check native coverage before drawing narrow blended, textured, orthographic four-vertex strips in the upscaled fast path. Stop as soon as both dimensions exceed one pixel or a single native sample is covered. Keep the two triangles together. Leave perspective, through mode, morphs, skinning, lighting, stencil, antialiasing and accurate mode alone.

Other games may intentionally draw subpixel details with these same states. Those details can now disappear when they would also be invisible at 1×. The check adds vertex projection work for qualifying strips. It has no disc ID, draw number or texture size dependency.

## Verification

- The new WebGPU case in `test/gpuEdgesTest.ts` originally returned green (65280) where the background should remain black. It now checks horizontal and vertical strips, including real one-pixel bars and bars touching only an inclusive edge, at 1×, 2×, 3× and 4×.
- The build, 485 unit tests, both player checks 56 standalone WebGPU cases and 45 PSP graphics cases passed.
- Chromium on localhost:18757 showed neither line after restoring slot 2 at 4×. The player submitted 100 frames in 5.108 seconds, then 104 in 5.101 seconds with Triangle held. I saved in slot 3, opened the uninstrumented build from scratch, loaded that slot and moved and attacked again at 19–20 FPS. The game stays in `5. slow`.

## Screenshots

Both captures use the same camera at 4× after a cold slot 2 restore, without input. The enemy animation is slightly further along in the second capture. Look at the center of the carpet near the bottom and the wall just right of the double door. The two vertical blue marks disappear while the health and targeting indicators stay visible.

![Before, Spider-Man 3 in the same tutorial fight at 4×](./images/2026-12-21-spider-man-collapsed-hud/before.png)

![After, Spider-Man 3 in the same tutorial fight at 4×](./images/2026-12-21-spider-man-collapsed-hud/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
