# Reuse small stencil targets in OutRun 2006

## Problem

The GE leaves REGION2 at 480 × 272 while it renders 64 × 64 RGBA5551 and 128 × 128 RGBA4444 reflections. The player treated both as 272 rows, so a complete reflection looked incomplete when rebound. Texture capture also rejected both formats. The trace showed six downloads from each stencil target per frame, plus two from RGB565.

## Change

Limit the height of narrow 16-bit stencil targets when the viewport width matches the stride and the scissor confirms both dimensions. A larger scissor forces a fresh selection. Pack color and stencil with the guest bit widths in the WebGPU snapshot, then sample the expanded channels directly. Preserve the high stencil bits when a save state needs the native words.

## Verification

The new tests originally observed 272 rows instead of 64 and a serialized pixel of 4430 instead of 37198. The build, 302 unit tests, 12 selected PSP graphics tests and all four WebGPU restore tests passed. The GPU test compares a color with nontrivial channel values and two stencil values against the CPU converter and verifies that rebinding needs no additional uploads.

At 2× in the same Sólo conducir slot 1, the 82–100 s guest window went from 11.59 to 19.81 FPS. Guest time was near real time in both runs. The car, road and reflections remained visible at the start and through the first bend. Four downloads per frame remain when the game reinterprets the same addresses in other formats. The optimization requires linear, single-level textures and leaves other layouts on their existing paths.

## Execution metadata

- Date: 2026-12-19
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
