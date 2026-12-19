# Avoid per-triangle feedback for fast dithered RGB565 source alpha

## Problem

The intact WipEout Pulse display lists enable standard source alpha on a small effect. This changed the profile relative to the old damaged slot. The grid made over 5,000 copies of a 256 × 256 rectangle per second at 2× and ran around 10 FPS.

## Change

Extend the fast dither path to ADD with source alpha and one minus source alpha. Preserve feedback for accurate mode, disabled fast blending, unsupported equations and destination alpha. As with fixed addition, dithering the source before host blending can change low bits of translucent edges.

## Verification

The source alpha regression initially saw an undefined component. Checked both native factors and the fallback cases. The build, 297 unit tests and seven PSP blend, depth, stencil and dither cases passed. The same clean grid reached roughly 13–15 FPS without the repeated copies. The next limiting factor is the synchronous transfer of narrow targets that share VRAM with the main depth plane.

## Execution metadata

- Date: 2026-12-19
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
