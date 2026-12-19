# Avoid sampling adjacent tiles in scaled sprites

## Prompts

> Por cierto, he notado que muchos juegos muestran artifacts de texturas en los bordes mostrando alguna pequeña franja, y luego en algunos polígonos que debían estar cerrados algunos píxeles vacíos, y luego algunos píxeles de algunas líneas de mas. Esto ppsspp lo solucionó? Cómo?

> Podemos aplicar esas correcciones nosotros?

## Problem

A green tile in a red atlas reproduced the fringe on the host texture before the native-size resolve. Scaling from 1× to 2× leaked red into 60 pixels of an 8×8 tile. Moving both endpoints and UVs half a pixel also left 31 pixels beyond the original rectangle. Clamping to the full texture would still allow reads from neighbouring tiles.

## Change

PPSSPP's [rectangle expansion](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/GPU/Common/SoftwareTransformCommon.cpp#L1081-L1136) distinguishes pixel mapping from border adjustments. The WebGPU vertex shader classifies the two original sprite endpoints per rectangle. The fragment shader samples texel centers for 1:1 mapping and bounds the footprint of other integer-aligned rectangles. Adjusting centered geometry also preserves the original absolute UV plane. Native scale, precise mode, repeating coordinates outside the image, resident render targets, narrow pitches and mipmapped draws retain their prior path.

## Verification

- Added a standalone WebGPU integration test. The original implementation produced a mixed color instead of green. The corrected test reads back every tile pixel and the surrounding border at 2×, 3× and 4×. It also checks precise blending mode and fractional UVs. The build, 293 unit tests, server test and ten selected rectangle, mip, texture and render target PSP tests passed.
- Played Lumines challenge mode, moved and dropped pieces, saved while paused after an initial busy response and resumed the same slot with the new shader. The active board remained visible at 29–30 FPS. Moved Lumines and [Crisis Core](2026-12-19-crisis-core-stall-updates.md) from untested to ingame. Also moved [God of War](2026-12-19-god-of-war-sustained-combat.md) and [Tekken](2026-12-19-tekken-arcade-round-timing.md) to ingame based on their verified combat runs.
- The atlas heuristic could affect deliberately filtered subrectangles. The test only covers through sprites. Triangle coverage needs separate treatment.

## Execution metadata

- Date: 2026-12-19
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
