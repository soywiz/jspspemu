# Keep 16-bit block transfers resident for palette effects

## Problem

After [fixing the disc open](2026-12-21-test-drive-unlimited-umd.md), Test Drive Unlimited drew the Memory Stick notice at 11–12 FPS at 4×. The GPU worker repeatedly forced a synchronous canvas read under `copyGeTransfer`. Every frame had 30 strips of 32 × 128 pixels and two of 256 × 16 pixels. Each copied part of the 5551 framebuffer into one scratch address, then applied palette lookups with shifts of 0, 5 and 10. Caching the scratch address alone would reuse the wrong content.

## Change

The fast WebGPU renderer keeps a reference to the immutable native 16-bit plane of the source and its byte offset. The palette shader reads through the original pitch. A transfer used for a later framebuffer restore uses the native plane too. A CPU read still packs each halfword with the original stencil. Save states retain the pre-lookup indices. Partial overwrites invalidate the complete palette view. Overlaps, wraps and unaligned copies use the original transfer path.

Compared [PPSSPP's framebuffer transfer handling](https://github.com/hrydgard/ppsspp/blob/ee224a78aaec4f103eb1fc0cc41f6273b3336f10/GPU/Common/FramebufferManagerCommon.cpp#L3009-L3058) and [Jpcsp's pixel sizes and row offsets](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/graphics/VideoEngine.java#L3471-L3543). No title-specific setting is needed.

## Verification

- The new WebGPU regression first detected an unexpected download. It now checks every palette output against the packed words, chains transfers, patches a word and checks both live memory and frozen indices.
- Build, 543 unit tests, four server checks, 15 WebGPU restore tests and 19 PSP graphics fixtures passed.
- Chrome, JavaScript and both workers at 1920 × 1088 with interpolation off. Slot 1 went from 41 presentations in 3.513 s with 1,303 canvas reads to 114 in 3.800 s with zero reads. The guest advanced by 3.804 s in the second run. The title menu and airport video also reached 30 FPS. This measurement excludes driving.
- Multiple partial or mixed transfers may still fall back to RAM. The existing limit of 16 simultaneous retained transfers remains in place.

## Screenshots

The same notice, after the load toast faded. The clock and Cross highlight are animated. The full 1272 × 285 region starting at y = 200 matched pixel for pixel.

![Before, Memory Stick notice in Test Drive Unlimited at 4×](./images/2026-12-21-test-drive-unlimited-clut16/before.png)

![After, Memory Stick notice in Test Drive Unlimited at 4×](./images/2026-12-21-test-drive-unlimited-clut16/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

> al final el objetivo es que arranquen todos los juegos del catálogo de psp

> y idealmente que vayan bien, a resoluciones 4x, y a velocidades originales

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
