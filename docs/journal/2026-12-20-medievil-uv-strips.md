# Group textured 3D strips while preserving each UV transform

## Problem

The [earlier strip experiment](2026-12-20-medievil-vertex-blocks.md) lost texture placement when it ignored scale and offset changes. In Dan's Crypt a single transfer contained 1,214 batches. For over 400 adjacent strips the changes were limited to vertex address, primitive count and the four texture transform registers.

I tried caching the last WebGPU pipeline by comparing its individual fields before building a JSON key. Draw time fell by about 7 ms per second, but the warm interval only improved from 31.70 to 31.91 FPS. I dropped this experiment.

## Change

PPSSPP keeps the UV scale and offset with each deferred draw in [DrawEngineCommon.cpp](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/GPU/Common/DrawEngineCommon.cpp#L1590). Jpcsp applies both in [VideoEngine.java](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/graphics/VideoEngine.java#L3329-L3330).

The fast WebGPU path now passes a table of transforms to the vertex shader. The upper byte of each packed index selects a transform. The remaining bits address the original vertex bytes, including any alignment gaps. Degenerate triangles restore even winding between strips. The last strip supplies the carried normal and UV.

Only combine long, directly textured strips eligible for GPU clipping that share the same texture bytes, palette and rendering state. Keep separate draws for partial debugger replays, precise rendering, feedback, mipmaps, resident render targets, narrow texture pitches, morphs, skinning and guest index buffers.

## Verification

Restored isolated slot 4 at 2× without input. The table shows instrumented results against `a7b25b8e`. Draws per frame are rounded.

| Build | FPS at guest seconds 641–647 | FPS at 648–658 | Speed at 648–658 | Draws per frame |
| --- | ---: | ---: | ---: | ---: |
| Before | 30.58 | 31.70 | 52.86% | 1,170 |
| After | 33.13 | 33.89 | 56.55% | 730 |

All 14 presentation checksums through frame 600 matched. In separate capture runs the PNGs at frames 3, 10, 55, 130 and 270 were byte-identical. Frame 55 shows the unchanged floor and archway.

| Before | After |
| --- | --- |
| ![Separate strips in Dan's Crypt](images/2026-12-20-medievil-uv-strips/before.png) | ![The same view with per-strip UV transforms in one draw](images/2026-12-20-medievil-uv-strips/after.png) |

The WebGPU regression first recorded three draws where one was expected. Fast mode now issues one, precise mode three. Both sample green, red and green and retain the final UV. A unit test checks odd and even winding, aligned gaps and boundaries for matrix, culling, scissor, depth, texture, mip and palette changes. The build, server check, 337 unit tests, 14 PSP graphics cases and 25 standalone WebGPU tests passed.

The production player showed 31 FPS after crossing the doorway and 30 while turning in the next room. MediEvil remains in the slow folder. [Depth reads](2026-12-20-medievil-depth-wait.md) still make the CPU wait for the GE. Later rooms and other GPUs may give different performance and floating-point rounding.

## Execution metadata

- Date: 2026-12-20
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
