# Keep offset CLUT16 copies on the GPU in Metal Gear Acid 2

## Problem

The European release presented at 30 FPS in the movement tutorial but downloaded a 512 × 544 canvas every other frame. A batch of 240 sprites samples the packed RGBA5551 color buffer at `0x04044000` through a 16-bit index with shift 15 and mask 1. Four one-pixel offsets put the 32 × 68 tiles just outside the display. Rejecting those positions made the ownership check cover 512 rows, extending past the 272 color rows into depth at `0x04088000`.

## Investigation and change

Limiting the guest copy from 524,288 bytes to 278,528 left all 54 downloads in place. Looking at the pending writes during the download was misleading because the color write had already been removed. Inspecting the surface before binding the texture identified the source. I discarded the guest copy change.

In Fast mode the sprite path now uses the exact source row interval for upright integer 1:1 CLUT16 copies with nearest filtering and clamped V. Clipping the destination can only remove samples. Keep the two-row margins on other eligible color bands and combine bounds per tile. A later tile that actually samples another surface still captures the extra data.

[PPSSPP tracks the highest sampled V for through draws](https://github.com/hrydgard/ppsspp/blob/ee224a78aaec4f103eb1fc0cc41f6273b3336f10/GPU/Common/TextureCacheCommon.cpp#L530-L545). [Jpcsp reads the declared texture size](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/graphics/VideoEngine.java#L5013-L5018). The optimization here is limited to batches where the emulator can bound the samples.

## Verification

- The offset-copy regression failed on the previous code. It covers 1×, 2× and 4×, an extra row in an adjacent surface, Accurate mode, linear filtering and swizzling.
- The build, 584 unit tests, 11 server checks, 18 restore cases, 44 edge cases, the strip test and four PSP CLUT fixtures passed.
- In Chrome with JavaScript dynarec, both workers and 1920 × 1088 internal rendering, each build presented 108 frames over 216 vblanks in 3.605 seconds at the same save point. Full canvas downloads dropped from 54 to zero.
- Restored slot 4, used movement cards, ended the turn and reached the yellow goal. A moving sample presented 120 frames in 4.004 seconds with 240 vblanks, no full canvas downloads and active audio. The result screen awarded 500 points and grade S. Later missions remain untested.

## Screenshots

Both captures come from slot 5 with the same hand, camera and settings. The animated card outline differs in some samples. The pair below matches pixel for pixel.

![Before, Metal Gear Acid 2 at the start of the second turn](./images/2026-12-22-metal-gear-acid-2-offset-copies/before.png)

![After, Metal Gear Acid 2 at the start of the second turn](./images/2026-12-22-metal-gear-acid-2-offset-copies/after.png)

## Execution metadata

- Date — 2026-12-22
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
