# Preserve render resolution through a tiled display copy

## Problem

The character creator in Phantasy Star Portable 2 (ULES01439) displayed jagged edges on the player's hair, eyes and outfit at 4×. The front buffer was already resident. The final GE pass sampled four slices of an RGBA8888 scene at 0x040cc000 from a native 512 × 272 snapshot into the 16-bit display page, throwing away the extra samples.

## Change

In fast mode, recognize contiguous unfiltered RGB sprites whose source and destination span exactly the same LCD pixels. Bind the original scaled color view only if the captured snapshot still owns the entire page, the target is distinct from the current attachment and there are no intervening changes. Scale the shader's texel coordinates and bounds. Blended, masked, partial, transformed and precise draws retain their existing handling. Saves and replays still own the native snapshot.

[PPSSPP binds framebuffer textures directly](https://github.com/hrydgard/ppsspp/blob/ee224a78aaec4f103eb1fc0cc41f6273b3336f10/GPU/Common/TextureCacheCommon.cpp#L2700). [Jpcsp looks up a matching GE texture for display](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/HLE/modules/sceDisplay.java#L317).

## Verification

- A two-color WebGPU regression returned the same green pixel for both host samples before the change. It now preserves the red and green samples and falls back to the original native snapshot after a CPU write.
- Build, 554 unit tests, six server tests, 43 WebGPU edge tests and 16 restore tests passed.
- Compared slot 2 in Chrome with both workers, JavaScript dynarec, 4× and interpolation off. The title still swapped once per two vblanks. The original presented 81 frames in 2.705 seconds and the new build presented 87 in 2.905 seconds.

## Limits

This preserves the final copy. A separate 512 × 512 texture extending into the eDRAM mirror still causes three downloads per frame in this scene. The character creator does not establish story or network compatibility.

## Screenshots

Face 4/20 at the same camera and zoom. Secondary animation and the background pattern advance independently. Compare the hairline, the diagonal armor seams and the white lettering.

![Before, Phantasy Star Portable 2 face editor at 4×](./images/2026-12-21-phantasy-star-2-display-copy/before.png)

![After, Phantasy Star Portable 2 face editor at 4×](./images/2026-12-21-phantasy-star-2-display-copy/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

> al final el objetivo es que arranquen todos los juegos del catálogo de psp

> y idealmente que vayan bien, a resoluciones 4x, y a velocidades originales

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
