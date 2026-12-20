# Restore opaque classroom objects in Danganronpa

## Problem

The English translation of NPJH50515 entered the first investigation at 30 FPS. The clock responded to the cursor, yet its close-up showed wallpaper through a faint outline. Chair backs and lights faded as the camera moved. I compared the same CHD and camera in PPSSPP 1.20.4 with software rendering in an isolated profile. Its clock face was white, the chairs were solid and the glare was present. A first attempt to use the remote debugger timed out, so I repeated the prologue with the debugger off.

## Investigation

Changing resolution or using precise blending left the problem intact. Forcing opaque draws exposed dark clock details and broke other transparency. Bypassing the fixed-point UV planes improved the close-up but made the clock disappear in the wide shot. That pointed to the sampled level. Both shadow and clock draws had vertex alpha 255. They used a 128×128 T8 texture with two smaller levels, TMODE `0x020101`, CMODE `0xff03` and CLOAD `0x20`. All 256 RGBA8888 entries fit in the 1 KiB load. Looking up level one 256 entries later read stale or empty colors.

## Change

Use the effective palette layout both for the texture cache key and for decoding. With separate palettes enabled, T4 advances by 16 entries per level. T8 can alternate banks with 16-bit colors. The other standard layouts wrap back to the first bank. Keep the existing extended CLOAD `0x40` case for compatibility.

[PPSSPP's software sampler setup](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/GPU/Software/FuncId.cpp#L307-L311) explains the hardware probe for T8 with a 16-bit palette. Its [texture cache](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/GPU/Common/TextureCacheCommon.cpp#L2366-L2373) retains the extended load. [Jpcsp](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/graphics/VideoEngine.java#L1369-L1371) reads the palette from the same base across levels.

## Verification and limits

- Before the fix the new upload test read `0x10000000` instead of `0xffffffff` at level one. An initial rule based only on load size then selected white instead of green for T8 with RGBA4444. The test now covers both, an extended load over identical bytes and independent T4 banks.
- Build, server check, 398 unit tests, 37 standalone WebGPU tests and 24 PSP graphics cases passed. These include the exp90 jobs in `gpu/exact/texture`, CLUT addressing, masks, shifts, offsets and mip filtering.
- In Chrome the fixed clock remained opaque at 1×, 2× and 4×. The cursor still picked it at 4×. This scene used RGBA8888 for mipmapped objects. The later 16-bit palette refinement was verified separately with tests. The prologue reached the classroom and the note was selectable. Later investigations and trials remain untested.

## Classroom

Both 2× Chrome captures use the opening camera after declining the prologue save. The cursor animation differs slightly. The chair backs, rear desks and ceiling lights are now solid.

![Before, the blackboard shows through the chairs and rear desks](./images/2026-12-20-danganronpa-mip-palettes/room-before.png)

![After, the chairs, wooden desks and lamps are opaque](./images/2026-12-20-danganronpa-mip-palettes/room-after.png)

## Screenshots

At 2× with xBRZ selected, move up from the initial crosshair and confirm the clock. Both captures show Makoto's first line. The wall seam is now hidden by the face of the clock.

![Before, the first classroom clock close-up in Danganronpa](./images/2026-12-20-danganronpa-mip-palettes/before.png)

![After, the first classroom clock close-up in Danganronpa](./images/2026-12-20-danganronpa-mip-palettes/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-20
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
