# Keep packed color lookups on WebGPU in Manhunt 2

## Problem

The opening level of Manhunt 2 (ULES00756) presented at the intended 30 FPS but forced one synchronous 512 × 544 canvas read per frame at 4×. The game samples a 512 × 512 indexed texture over a 272-row RGBA5551 target at `0x040cc000`. The old full-height ownership check failed. A disc warning for an optional movie was unrelated. That filename was absent from the disc directory and play continued.

## Change

The fast sprite path bounds the rows needed by short, upright through sprites. For each of eight bands the game shifts by 0, 5 and 10 to look up individual channels. Retain the packed rows on the GPU with a two-row filter margin, freeze any trailing guest-memory taps and include the wrapped last row at the top. Unproven bounds and incomplete interior rows retain the existing fallback. Save states keep the original sampled indices.

PPSSPP [matches 16-bit surfaces with CLUT16](https://github.com/hrydgard/ppsspp/blob/ee224a78aaec4f103eb1fc0cc41f6273b3336f10/GPU/Common/TextureCacheCommon.cpp#L1384-L1388). Jpcsp [extracts halfwords before lookup](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/memory/ImageReader.java#L148-L152).

## Verification

The band regression failed before the change. The build, 581 unit tests, 18 framebuffer restore cases, 44 edge cases, the strip suite and four PSP CLUT fixtures passed. WebGPU output matched CPU palette decoding with two overlapping targets, wrapped taps and interior bands.

Chrome with the JavaScript dynarec and split workers presented 108 frames in 3.6 seconds on each build. Full canvas reads fell from 108 to zero. Moving down the corridor on the new build produced 132 presents and 264 vblanks in 4.4 seconds with all 207 measured audio blocks active. Saving and loading slot 4 worked. Verification covers the opening of Despertar, including movement and tutorial prompts. Later levels remain untested.

## Screenshots

Both captures use slot 4, the same camera and 1920 × 1088 internal rendering. The animated noise and idle pose vary slightly. The effect remains visible without the readback.

![Before, Manhunt 2 at the opening corridor of Despertar](./images/2026-12-22-manhunt-clut16/before.png)

![After, Manhunt 2 at the opening corridor of Despertar](./images/2026-12-22-manhunt-clut16/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-22
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
