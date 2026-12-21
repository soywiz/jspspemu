# Keep shifted color and depth strips on WebGPU

## Problem

The opening of Belfast in the Rain in Gundam Battle Chronicle (ULJS00122) ran at 20 FPS at 4×. Each frame downloaded a 512 × 544 staging image and a 96 × 96 image. Both reads came from filling gaps in an RGBA5551 texture at 0x04088000. Its 192-pixel pitch spans a color pass, translated depth and a 96-pixel post-processing surface starting at column 128 of row 106.

## Investigation and change

Allowing depth with a mismatched bank length moved the download to a texture with a 96-pixel stride. Allowing single-row copies there moved both downloads into the last 192-wide pass. Depth only covered the first 128 pixels of the boundary row. Both owners had to participate.

In `src/core/gpu/webgpu/framebuffer.ts`, split the surviving color and depth ranges at texture and source row boundaries. Group consecutive complete rows, and combine a split row only if all sampled pixels have an owner. Incomplete rows still use guest memory. For unaligned expanded depth pitches, issue individual WebGPU copies for runs of at most 32 rows. Longer unaligned runs still use the fallback. The first implementation scaled the packed 16-bit row offset twice. The existing wide RGBA cases caught it and the correction scales only the column.

Compared [PPSSPP's byte pitch and offset checks](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/GPU/Common/TextureCacheCommon.cpp#L1311-L1434) and [Jpcsp's cached GE textures](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/graphics/VideoEngine.java#L5969-L6041). The composition uses jspspemu's own deferred VRAM ranges and snapshot layout.

## Verification and limits

- The new unit case first counted one download instead of zero. It now compares the materialized bytes of all three captures with the saved and current pixels. A real WebGPU test checks all 6,144 pixels of a second mixed 96 × 64 texture, including both shifted ends.
- Build, 510 unit tests, two server checks, 63 standalone WebGPU cases and 52 PSP graphics tests passed.
- In Chrome with both workers at 4×, warmed up slot 4, loaded it again, waited 13.6 seconds and held forward and Cross. Before, 162 images in 8.108 s and 324 downloads. After, 242 images in 8.101 s and zero downloads, from 20.0 to 29.9 FPS. Both continuous audio channels filled all 422 callbacks in each nine-second sample.
- The guest clock was at full speed on both builds. A different number of game frames per vblank changes the relative timing of rain, targeting and the partner. The short unaligned copies add commands and the performance gain can vary with the GPU.

## Screenshots

Belfast docks from the same slot and stationary camera just before the movement test. The timer differs by 1.07 seconds. The partner and the rain are moving.

![Before, Belfast docks in Gundam Battle Chronicle at 4×](./images/2026-12-21-ge-shifted-color-depth/before.png)

![After, Belfast docks in Gundam Battle Chronicle at 4×](./images/2026-12-21-ge-shifted-color-depth/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
