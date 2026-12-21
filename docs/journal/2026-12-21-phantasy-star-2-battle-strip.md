# Avoid downloading three GPU pages for a nearest combat copy

## Problem

The first Evil Shark encounter in Phantasy Star Portable 2 (ULES01439) still read back 512 × 544 pixels three times on frames using a battle effect. The previous orthographic change handled transformed strips. These 18 vertices were through-mode pairs with unsigned texel coordinates from (0, 0) to (512, 272). The declared 512 × 512 texture at 0x04154000 crossed the eDRAM mirror.

## Investigation and change

[PPSSPP's through decoder](https://github.com/hrydgard/ppsspp/blob/ee224a78aaec4f103eb1fc0cc41f6273b3336f10/GPU/Common/VertexDecoderCommon.cpp#L352) keeps texel bounds. [Jpcsp's vertex reader](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/graphics/VertexInfoReader.java#L826) allows native through coordinates. A 274-row probe cut three downloads to one. The remaining download came from the extra row at V = 511 reserved for repeat filtering.

Fast mode now checks every column for upright, pixel-aligned, one-to-one nearest sampling. In that case the pixel centers stay inside the source and need no extra wrapped row. Keep filtering, deformation, indexed and precise draws on the previous paths. No disc ID participates.

## Verification

- A snapshot test downloaded once before the fix. It now captures without downloading and can still recover every source pixel for a state. A WebGPU test checks four columns of every host row at 4×.
- Build, 570 unit tests, 11 server checks, 44 WebGPU edge tests, 16 restore tests and the strip test passed.
- Chrome with both workers, JavaScript dynarec and 1920 × 1088 output presented 126 frames in 4.20 seconds on both warmed runs. The readback count fell from 69 to zero. Both had 197 full audio callbacks. The first run after reload presented 123 frames during warmup.
- In an 11.30-second combat run the game presented 339 frames in 677 vblanks with 532 full audio callbacks, zero underruns and zero readbacks. Reopening the uninstrumented player and loading slot 5 again reached Emilia's victory dialogue and awarded experience.

## Scope

Moved the local disc from @untested to perfect for the tested route. Character creation, the initial story and first battle do not cover the rest of the campaign or online play. Network imports remain unresolved.

## Screenshots

The same restored slot 5, forward movement and attack sequence at 4×. The capture was requested 1.6 seconds into each replay. Combat animation and timer boundaries vary slightly.

![Before, Evil Shark combat copy](./images/2026-12-21-phantasy-star-2-battle-strip/before.png)

![After, Evil Shark combat copy](./images/2026-12-21-phantasy-star-2-battle-strip/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
