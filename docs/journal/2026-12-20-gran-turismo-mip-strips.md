# Batch mipmapped strips while preserving their individual level offsets

## Problem

The Gran Turismo start still took about 95 ms per frame after moving double-alpha blending into WebGPU. A GPU worker sample showed repeated uploads, context capture and texture plane setup. In a submission with 8,635 batches, 6,773 consecutive pairs of strips differed only in TBIAS or in TBIAS and the PRIM count.

## Investigation

- Pulling short filtered 3D strips in the vertex shader avoided one draw per triangle and reached 92 frames in 5.10 seconds. It still uploaded thousands of small draws.
- Temporarily coalescing changes to TBIAS reached 217 frames in 5.11 seconds, but it gave earlier strips the last level offset. A two-color mip test demonstrates the error. Both strips sampled blue when the left strip should sample green.
- [PPSSPP](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/GPU/Common/TextureCacheCommon.cpp#L222-L254) applies the level offset in sixteenths. [Jpcsp](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/graphics/VideoEngine.java#L5172-L5177) sign-extends the high byte independently of the level mode.

## Change

Record a vertex range when only the bias byte changes on a compatible 3D strip. The transfer carries one signed integer per vertex only for batches with bias changes. The shader reads the bias alongside the position and passes it flat to the sampler. Using vertex ranges avoids counting degenerate connector indices. The final TBIAS register stays available to subsequent draws and context saves. Level mode changes still split the batch.

Short bilinear mipmapped strips with clipping and depth testing can use the existing large-mesh vertex shader at scales above 1×. Keep the CPU plane path for precise mode and through-mode blits. The rule has no game IDs.

## Checks and limitations

- The GE regression initially emitted four uniform draws. It now emits two, with signed offsets and consecutive bias changes intact. The WebGPU regression renders the correct two colors in one draw.
- Slot 1 on Apricot Hill at 4× went from 55 presentations in 5.17 s to 207 in 5.11 s. A second window along the straight produced 209 in 5.10 s. Both advanced 306 vblanks and about 5.1 seconds of PSP time. One later submission contained 1,679 batches. The sample covers the race start and straight only.
- Hardware derivatives and interpolation can differ near mip thresholds. The measurements do not establish sustained 60 FPS. The isolated NeHe 06 check started at 4×, cycled through 1× to 4×, and showed 60 FPS at both ends.
- Repeated the test after consolidating the mesh checks and moving Gran Turismo to ingame. The final build presented 323 frames in 8.119 seconds. The emulated clock advanced 8.094 seconds in 8.101 host seconds. Build, 458 unit checks, both player/server tests, 51 standalone WebGPU tests and 35 PSP checks passed.
- A pre-fix state from the English race confirmation still stalled at the GT logo. The new font handler was present, but that saved heap still contained the old glyph allocations and no further flush occurred before the allocation loop. Starting from a clean launch or the new grid save worked. Avoid editing the guest heap on restore.

## Screenshots

Same slot 1 race and camera at 0.583 s on the clock, at 4×. The first capture precedes both the double-alpha and mip bias changes. The second includes both. The accelerator prompt and the wall clock differ between captures.

![Before, Gran Turismo at the Apricot Hill start with the camera facing the Toyota bridge](./images/2026-12-20-gran-turismo-mip-strips/before.png)

![After, Gran Turismo at the Apricot Hill start with the camera facing the Toyota bridge](./images/2026-12-20-gran-turismo-mip-strips/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

> al intentar entrar en una carrrera lleva más de 1 minuto así y no avanza

> haz que el emulador tenga una escala de 4x por defecto

## Execution metadata

- Date — 2026-12-20
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
