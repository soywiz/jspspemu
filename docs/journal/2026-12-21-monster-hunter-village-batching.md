# Group filtered GE strips with baked vertex colors

## Problem

After [packing sparse indices](./2026-12-21-monster-hunter-sparse-strips.md), the first view of Pokke Village in Monster Hunter Freedom Unite still averaged 20.6 FPS in Chrome at 4×. One frame had 5,133 batches. Among adjacent strips 2,774 pairs had identical state and another 1,824 differed only in PRIM. The common vertex formats 0x111a and 0x91a supply colors, UVs and positions but no normals. The fast rigid mesh path required normals.

## Change and trade-off

In src/core/gpu/gpu_vertex.ts the existing fast mesh batcher now accepts short indexed triangle strips with vertex colors and 16-bit positions and UVs, up to 16 indices. Depth testing, clipping, direct texture coordinates, linear filters and no extra mip levels are still required. Framebuffer feedback must still submit the pending batch before the next strip samples it.

Combining very small meshes may change UV rounding when the renderer switches to hardware interpolation. The accurate path and unfiltered, untextured, 2D and depth-disabled cases keep their previous behavior.

## Verification

- The regression in test/gpuTest.ts first recorded two four-index draws instead of one 12-index triangle list. It now also checks the framebuffer hazard, disabled bilinear filtering, disabled depth and missing color.
- Build, 467 unit tests, both player/server tests, 53 standalone WebGPU checks and 28 PSP graphics cases passed.
- With both workers running, slot 1 presented 153 frames in 5.102 s with 305 vblanks (30.0 FPS). I walked from the bed to the door and left the house. I saved slot 2 outside, moved, restored it and walked downhill. The two walking samples each gave 153 presentations and 306 vblanks in 5.1 s at 1920 × 1088.
- A cold launch also found the saved character TEST and read the 1,483,024-byte MHP2NDG.BIN from the emulated Memory Stick. The cold load and the emulator snapshot are separate tests. Quests and multiplayer remain unverified.

## Screenshots

Slot 1 in Pokke Village, Chrome at 4×. Both screenshots were requested 1.9 s after loading the state. The camera moves while the emulator restores and starts presenting.

![Before, Monster Hunter Freedom Unite village panorama](./images/2026-12-21-monster-hunter-village-batching/before.png)

![After, Monster Hunter Freedom Unite village panorama](./images/2026-12-21-monster-hunter-village-batching/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
