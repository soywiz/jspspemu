# Keep native samples inside paletted portrait tiles

## Prompts

> los personajes en grande mientras hablan salen cuadriculados

> con artefactos en cuadrícula

## Investigation

The Odin dialogue portrait in Valkyrie Profile used 62 separate through strips with four short XY and UV vertices. Mirrored 16 by 16 cells came from unrelated positions in a clamped 256 by 256 T8 atlas. The hair, cheek, arm and cape were clean at native scale. At 2×, bilinear filtering reached into neighboring cells. Neither the sprite fix nor the repeated VRAM slice fix applied. Disabling filtering for every paletted strip removed the lines but also lost deliberate interpolation.

## Change

In Fast mode above native scale, sample integer aligned, axis-aligned 1:1 atlas tiles at native texel centers in either direction. This follows the idea behind PPSSPP's smart 2D filtering. Stretched, fractional, full-texture, repeating and mipmapped draws retain their original paths.

## Verification and risks

The regression returned 36719 instead of 65280 before the fix. All five standalone WebGPU edge cases passed, including every pixel of adjacent and reversed tiles at 1× through 4× and the stretched and precise controls. The build, 294 unit tests, server checks and 17 PSP GPU cases passed. Restored the actual dialogue at 2×, 3× and 4× and checked the uninstrumented player at 2×. The grid was gone. Other primitive layouts may need separate handling.

## Execution metadata

- Date: 2026-12-19
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
