# Keep automatic and constant mip levels in a single strip draw

## Problem

At Apricot Hill, changing only the mode and offset in TBIAS still ended hundreds of draws per frame. An initial attempt to merge these draws sampled blue on both sides of the two-color test. The left strip needed the automatic level and the right needed the constant level even though both used the same offset.

## Change

The fast filtered mesh path now stores the two mode bits and the signed offset together in the existing per-vertex word. The fragment shader separates them before calculating the level. This preserves the final GE register, including changes with no intervening vertices. Switching to slope mode, changing reserved bits, disabling bilinear filtering or disabling fast mesh batching retains the previous boundaries. Old saved batches get their common mode from their saved TBIAS register.

[PPSSPP](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/GPU/Common/TextureCacheCommon.cpp#L222-L254) and [Jpcsp](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/graphics/VideoEngine.java#L5172-L5177) separate the signed level offset from the level mode.

## Checks and limitations

- The GE test initially produced four batches instead of two. It now covers both directions, a bias of −128, slope mode and the unbatched paths. The two-color WebGPU test now shows green and blue in one draw.
- Build, 508 unit tests, both server checks, 62 standalone WebGPU tests and 28 PSP graphics cases passed, including mipmaps, texture matrices and filtering.
- In Chrome with both workers at 4×, holding Cross after loading slot 1 gave 228 presentations in 5.110 s before and 230 in 5.115 s after. A repeat gave 213 in 5.103 s. None downloaded a render target. Separate moving samples averaged about 1,472 draws per complete pass pair before and 1,388 and 1,495 after. Camera position and host load vary. The FPS difference is inconclusive and the race still runs below 60 FPS.
- The remaining risk is level selection near a derivative threshold. Keep Gran Turismo in ingame.

## Screenshots

Slot 1 at the Apricot Hill start, same front camera and 4× settings. The race clock reads 1.533 s before and 1.566 s after. Check the sponsor boards, track and mirror. The wall clock and other cars advance between samples.

![Before, Gran Turismo at the Apricot Hill start](./images/2026-12-21-ge-strip-level-modes/before.png)

![After, Gran Turismo at the Apricot Hill start](./images/2026-12-21-ge-strip-level-modes/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
