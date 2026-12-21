# Reuse projected Bézier and spline meshes across GE lists

## Problem

After [eliminating the two texture downloads](./2026-12-21-coded-arms-clut16.md), the Coded Arms lift still ran at 13.4 FPS. Dropping the resolution to 1× made no measurable difference. In the GE worker, 1,276 of 2,020 samples were in lerpPosition, tessellate or cubic. The emulator worker spent most of its samples waiting. The game submitted 4 × 4 patches repeatedly, often with different textures.

## Change and limits

Keep the existing GE interpolation, including its rounding at each stage as described by [PPSSPP](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/GPU/Common/SplineCommon.cpp#L98-L167). [Jpcsp](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/graphics/VideoEngine.java#L7585-L7609) checks a vertex cache before evaluating its Bézier grid.

Share a patch buffer across lists on one GPU, outside serialized guest state. Key projected geometry by grid dimensions, divisions, edge flags, primitive, generated format, explicit UVs and facing. A hash only finds a candidate. Compare all control bytes after indexing, morphing and skinning. The draw buffer takes a copy before later transformations. Through-mode patches can depend on raster state and bypass this cache. Cap retained geometry and controls at 4 MiB and 512 entries per GPU. Rapidly changing patches can still pay the lookup cost without reuse.

## Verification

- The new test initially failed the repeat lookup. It covers texture changes, normal generation, facing, primitive, subdivision, spline edges, changed indices and a forced hash collision. Build, 496 unit tests, 2 player/server checks and 28 PSP graphics cases including both curve primitives passed.
- At 4×, slot 3 gave 92 presentations in 4.601 s and 276 vblanks in 4.605 s of guest and host time. A second window showed 73 presentations in 3.654 s and no downloads. This is the same one frame per three vblanks as training level 1.
- In a separate live sample 6,944 of 7,504 patch calls reused a mesh. A fresh independent evaluation of the first 140 hits matched every vertex byte and index. The active cache held 179 entries and 821,868 bytes.

## Screenshots

Training level 2, restored slot 3 at 4× with no movement. The chevrons, minimap and idle weapon animate. The lift and corridor geometry should match.

![Before, Coded Arms at the level 2 lift with a lit patch mesh](./images/2026-12-21-projected-patch-cache/before.png)

![After, Coded Arms at the level 2 lift with a lit patch mesh](./images/2026-12-21-projected-patch-cache/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
