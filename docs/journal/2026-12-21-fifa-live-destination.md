# FIFA 14 at 4× — blend repeated shadows directly into the destination

## Problem

The opening kick ran at 30 FPS, but the camera behind the keeper fell to 11.17 FPS in Osasuna vs Athletic. Slot 2 in the Spanish release (ULES01590) reproduces the problem with no controller input. Neither run downloaded pixels to the CPU. The GPU copied the 1920 × 1088 image 55,104 times for 57 presentations in 5.102 seconds to feed overlapping primitives.

## Change

The GE source factor is fixed black, so addition and reverse subtraction both reduce to multiplying the current destination by twice the source alpha. In fast mode for RGBA8888, WebGPU can read that live destination in the blend unit. The fragment shader supplies the first part of the gain as alpha and the excess as RGB. The two blend terms are source RGB times destination RGB and destination RGB times source alpha. Stencil remains separate. Alpha, color and fog processing precede the split.

Clamping the whole gain to one would lose brightening above alpha 128. Splitting at 256 keeps 128 neutral even after repeated draws. [PPSSPP's blend selection](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/GPU/Common/GPUStateUtils.cpp#L469-L485) describes the clamping problem and its framebuffer read path. [Jpcsp's software renderer](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/graphics/RE/software/RendererTemplate.java#L1763-L1768) computes the destination factor from source alpha. The single-pass shortcut here only applies when the source term vanishes. Accurate mode keeps the integer calculation.

## Verification

- Before the change the new selection test returned no native blend and the WebGPU regression counted a feedback copy. Afterward the tests exercised all 256 alpha values on one and two overlapping layers, both eligible equations, and fallback controls.
- Build, 501 unit tests, 2 server tests, 60 standalone WebGPU cases and 35 PSP graphics cases passed.
- The same view reached 153 presentations in 5.101 seconds, 29.99 FPS. The 1920 × 1088 copies fell to zero. The normal 2048 × 1088 copy per presentation remained. Emulated time advanced 5.105 seconds in 5.104 seconds of wall time, up from 1.901 seconds in 5.101 seconds.
- Taking the kick, passing and sprinting gave 28.45 FPS on a cold transition with brief audio starvation while the PSP test suite was also running. A warm repeat reached 351 frames in 11.702 seconds. Both active channels filled all 516 callbacks over the final 11-second sample without drops.

## Remaining risks

Fast blending can round differently. The ramp allows one channel level of error after one layer and three after two, with exact results at alpha 128. More overlaps can compound rounding. The timing samples cover this match and adapter only.

## Screenshots

Both captures use 4× and slot 2 about 2.57 seconds after Load with no controller input. The match clock stays at 05:45. The keeper and crowd animation advance by different amounts because the game runs faster.

![Before, FIFA 14 Osasuna goal kick at 05:45 with the keeper facing the pitch](./images/2026-12-21-fifa-live-destination/before.png)

![After, FIFA 14 Osasuna goal kick at 05:45 with the keeper facing the pitch](./images/2026-12-21-fifa-live-destination/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
