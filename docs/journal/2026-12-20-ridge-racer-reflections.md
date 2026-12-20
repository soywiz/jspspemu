# Blend doubled-alpha reflections on RGBA5551 without screen copies

## Problem

The rotating car on Ridge Racer's race confirmation screen slowed to 3–10 FPS at 2×. The GE worker spent 12,331 full 960 × 544 feedback copies on eleven presented frames. A texture download probe found zero CPU readbacks here. Each reflection triangle forced a separate render pass even though the destination factor was fixed white.

## Change and references

Reuse the existing doubled-alpha source calculation for RGBA5551 when fast 16-bit blending is enabled. The shader multiplies the fogged color by twice the original source alpha with integer GE rounding, applies dithering and lets WebGPU add the destination. Doubling normalized alpha directly would clip factors above one. [PPSSPP](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/GPU/Common/GPUStateUtils.cpp#L347-L391) also supports precomputing the source term. [Jpcsp](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/graphics/shader.frag#L856-L860) uses a doubled source factor.

Fast mode retains the intermediate channel precision until framebuffer resolve. Multiple overlapping layers or signed dither can differ from the PSP's per-layer rounding. Accurate mode and disabling fast 16-bit blending retain the existing destination read. RGB565, non-white fixed destinations and masked draws remain outside the new path.

## Verification

- Before the change the unit test found no native blend and the WebGPU regression counted one copy where zero were expected. Checked the channel result for all 256 source alphas with RGBA5551 dithering in both modes. The build, 407 unit tests, isolated server, 43 standalone WebGPU checks and nine PSP graphics cases passed.
- Restarted the European release in Chrome and entered Single Race with the same car and route. The confirmation screen presented 99 frames in 1.65 seconds with 792 native additive draws, zero feedback copies and zero readbacks. The car, reflected light and decal remained visible. Separate readbacks still affect the race itself.

## Screenshots

Seaside Route 765, Skykid Fiera Type-S, Spanish UI, 2×. The car rotates continuously. The second image is the closest view from a series sampled every 300 ms, so the angles differ slightly.

![Before, Ridge Racer confirmation screen with reflections on the red car](./images/2026-12-20-ridge-racer-reflections/before.png)

![After, Ridge Racer confirmation screen with reflections on the red car](./images/2026-12-20-ridge-racer-reflections/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-20
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
