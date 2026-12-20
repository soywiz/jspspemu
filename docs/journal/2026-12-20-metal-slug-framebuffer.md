# Keep Metal Slug Anthology's final scaling pass on the GPU

## Problem

The European release reached Mission 1 at 30 FPS, but the game thread spent almost half of each second waiting in draw sync. Profiling three readbacks per frame pointed to a single texture read in OptimizedBatch. The 512 × 512 RGBA8888 image starts at 0x0414C000. Reading its entire megabyte wrapped around eDRAM and resolved the offscreen image and both display buffers.

## Change

The game uses two indexed triangles to scale a 304 × 224 image to the height of the screen. In Fast mode, validate all six references and require a common top and bottom for screen Y and texture V. Capture only the sampled rows plus two for filtering and interpolation. The existing GPU snapshot now covers that whole range. Leave perspective, mipmapped and conflicting coordinates on the full path.

[PPSSPP](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/GPU/Common/TextureCacheCommon.cpp#L530-L545) also uses through-mode V bounds to limit texture work. Its cache keeps a high water mark across uses. Here the bound applies to one immutable capture.

## Verification

Loaded European slot 4 at the first jungle statue in a fresh player for each run, 2× WebGPU, no input. Over the same 16 reports, average readbacks and color reuploads each fell from 89.81 per second to zero. Draw sync fell from 483.8 to 56.7 ms per second. Both runs held 100% emulated speed at about 29.94 FPS. All 14 frame checksums matched through frame 600. Five PNGs also matched byte for byte.

A new test initially captured the entire texture. It now requests 226 rows and exercises conflicting corners, NaN, Accurate mode and projected geometry. The build, 344 unit tests, server check, 14 PSP graphics cases and 25 standalone WebGPU tests passed.

## Limits

This saves GPU transfers while keeping the observed frame rate. Other games in the anthology and later levels remain unmeasured. Three missing menu symbols were present before the optimization and are a separate font issue.

## Execution metadata

- Date: 2026-12-20
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
