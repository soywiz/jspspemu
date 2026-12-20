# Display both LCD pages on a wide GE framebuffer

## Problem

Silent Hill Shattered Memories (ULES01352) alternated a complete menu with a black screen carrying only the leftmost 32 pixels. A premature swap seemed possible. The GE worker trace showed a different cause. Both busy and idle lists presented 0x040d4000 correctly and missed 0x040d43c0. The game draws fifteen 32-pixel sprites to X 0–479 or 480–959 on a 1024-pixel RGB565 pitch. The host attachment stopped at 512, so the second display address fell back to the CPU canvas with only 32 pixels of useful data.

## Change

- In `src/core/gpu/webgpu/driver.ts`, recognize through-mode LCD sprite batches on wide pitches and reuse the pixel origin for scissoring, vertex positions, texture sampling and dithering. The guest vertices and stride are preserved.
- In `commands.ts` and `framebuffer.ts`, keep a 480-pixel surface for each display address. Equal-pitch surfaces with disjoint columns stay valid across flips. Count only the visible extent of the final row, including when restoring a saved scanout.
- Compared PPSSPP `GPU/Common/FramebufferManagerCommon.cpp` (cde820ca, FindDisplayVFB and IsValidDisplayRange) and Jpcsp `sceDisplay.java` (00ac4d6d, distinct base, stride and visible width). PPSSPP can present an offset into a larger texture. This implementation keeps the existing 512-wide host storage and gives each page its own origin.

## Verification

- The new `test/gpuEdgesTest.ts` case initially returned black instead of 0x07e0 at column 32 of page two. The restore check independently failed on the 1024 pitch. Both pass at 1× and 2×, including padding, first and last rows, and flipping back.
- Same local Chrome profile and 2× settings. Before the change 13 of 90 sampled animation frames showed the clipped CPU canvas. Afterward all 90 showed a complete WebGPU image at profile selection, with both display addresses matched across 240 presentation requests. The menu reported 60 FPS. Selecting the profile and starting a game reached the home video.
- Build, 398 unit tests, server test, 38 standalone WebGPU tests and 24 targeted PSP graphics tests passed.

## Remaining risk

This covers full LCD-sized sprite batches without depth or stencil tests. Arbitrary wide 3D surfaces and pages constructed across partial draws still use the standard attachment. The intro alone does not establish gameplay or audio compatibility.

## Screenshots

Same profile selector in the isolated browser. The first shot catches the clipped page during the alternating failure.

![Before, Silent Hill Shattered Memories profile selection](./images/2026-12-20-side-by-side-lcd-pages/before.png)

![After, Silent Hill Shattered Memories profile selection](./images/2026-12-20-side-by-side-lcd-pages/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-20
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
