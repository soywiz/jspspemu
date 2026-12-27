# Reduce framebuffer copies in Fired Up at 4×

## Problem

Fired Up ran near 30 FPS in its menu but slowed sharply during the Capital City introduction and first mission. One mission profile spent 6.7 seconds in renderer submissions and about 0.8 seconds building commands, including more than 75,000 framebuffer copies. The GPU fences accounted for much of the remaining time. Pixel readback was negligible, and earlier 1× and texture scaling checks still reproduced the slowdown.

## Change

The fast RGBA8888 path uses WebGPU's blend unit for two additional dithered additive combinations. A unit source can blend with a source-alpha destination factor. The case where each term multiplies by the other term's color can blend in hardware when stencil testing is disabled. Partial color masks and non-copy logic operations retain their existing handling.

The fast path applies dither to the source before the hardware blend, which can shift low color bits. Precise blending keeps the PSP ordering. The hardware dither fixture and PPSSPP's software renderer cover dithering on RGBA8888. [PPSSPP pixel pipeline](https://github.com/hrydgard/ppsspp/blob/29f0a23d470b160606fe0c25f0f663baa3b8d226/GPU/Software/DrawPixel.cpp#L741) · [Jpcsp software renderer](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/graphics/RE/software/BaseRenderer.java#L209)

## Verification

- An eight-second run from the Capital City introduction checkpoint improved from 5.9 to 28.7 FPS with the unit-source blend change at 4×. From the same driving checkpoint and with the same input sequence, the color-factor change improved a separate eight-second run from 14.2 to 27.4 FPS.
- After warming the renderer, an 18.5-second run of driving and firing at 4× presented 542 frames, or 29.3 FPS, with normal game speed and no runtime dialog. The opening still reports the separate unresolved `sceIoUnassign` import. The local ISO moved from `5. slow` to `ingame`. Later missions and precise-mode speed remain unverified.
- Both new blend-selection tests failed before their respective changes. The build, 687 unit tests, 12 local server tests, and the `gpu/dither/dither` and `gpu/commands/blend` integration fixtures passed.

## Execution metadata

- Date: 2026-12-27
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
