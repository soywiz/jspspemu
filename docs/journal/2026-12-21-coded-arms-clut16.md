# Keep both reads of the Coded Arms lift effect on WebGPU

## Problem

The second training room in Coded Arms (ULES00124) ran at 11.1 FPS at 4×. A 3.652 s trace recorded 41 presentations and 80 synchronous downloads, split equally between 256 × 512 and 256 × 508. A 256 × 256 RGBA5551 effect at `0x04154000` kept the first and last rows of the earlier pass. A second draw owned rows 1 through 254.

## Investigation and change

The game reads those halfwords as CLUT16. Extract the appropriate halfword before applying the frozen palette, and let each pass write its own destination rows. Keep the existing whole-word depth lookup. [PPSSPP](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/GPU/Common/TextureCacheCommon.cpp#L590-L603) also handles indexed framebuffer lookups on the GPU. [Jpcsp](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/graphics/VideoEngine.java#L1434-L1436) shows the per-index shift, mask and offset.

That alone still took 2.301 s for 25 frames. A later RGBA8888 texture at `0x04088000` reached the same snapshots through a row gap at `0x04173800`. Three narrow rows were owned by one write and the fourth by the other. Combine disjoint strips when they span the complete destination row. Leave incomplete rows on the RAM path.

## Verification and limits

- The new WebGPU case initially had no resident source. It now matches the CPU decoder across both lanes and all rows after the live palette changes. It also checks saved bytes and rejects incomplete ownership.
- The wide texture test initially forced two downloads. Now it needs none for complete rows and still resolves one snapshot when the fourth strip is missing.
- Build, 495 unit tests, 2 player/server checks, 59 standalone WebGPU cases and 31 targeted PSP tests passed.
- A fresh Chrome worker restored slot 3 at 4× and presented 49 frames in 3.654 s with zero readbacks. Longer runs at 1× and 4× produced 56 and 57 frames respectively in 4.213 s. Profiling still shows substantial patch tessellation time. This room remains below the 20 FPS observed on the first floor.

## Screenshots

Training level 2, same camera at the lift, 4× on both builds. The animated chevrons and pistol idle pose are at different phases. The wall, shading, aiming reticle and HUD should remain intact.

![Before, Coded Arms training level 2 at the lift at 4×](./images/2026-12-21-coded-arms-clut16/before.png)

![After, Coded Arms training level 2 at the lift at 4×](./images/2026-12-21-coded-arms-clut16/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
