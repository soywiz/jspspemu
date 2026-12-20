# Share one destination copy across disjoint rows of a strip

## Problem

The Japanese release of Tactics Ogre (ULJM05753) rendered the title menu at 15.3 FPS in Chrome at 2×. The [PPSSPP compatibility note](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/assets/compat.ini#L288-L296) suggested checking mipmapped text. Menu glyphs were legible. Instead, the animated clouds triggered 30,687 full-size feedback copies in 53 frames over 3.467 seconds.

## Investigation and change

The existing screen grid check only recognized a unit projection with vertical columns. These strips use a scaled orthographic projection and constant Z. Each pair of vertices forms a vertical edge of a cell. Rows run in opposite directions and three coincident vertices at the join prevent any triangle from crossing the seam. Replacing the doubled-alpha blend with a clamped hardware factor would risk changing the colors. See [PPSSPP](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/GPU/Common/GPUStateUtils.cpp#L347-L391) and [Jpcsp](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/graphics/shader.frag#L856-L887).

The WebGPU driver now passes the current transform to the grid check in `gpu_vertex.ts`. In fast mode, strictly ordered rows with independent X and Y transforms can reuse one destination snapshot per strip. The shader still applies the existing blend equation. Folds, incomplete connectors, changing depth, skinning, morphing and perspective transforms keep the previous path. Accurate mode stays unchanged.

## Verification and limits

- A new regression failed before the change. It checks a reflected grid, broken seams, overlapping rows, a reversed cell, depth changes, coupled transforms and a bad index.
- With both workers running, the same menu presented 306 frames in 5.101 seconds (60.0 FPS) and made 13,770 full-size feedback copies (45 per frame). One synchronous readback remained per frame in both runs. The separate scrolling introduction ran at about 52 FPS.
- Booted a new game and verified the Japanese title, naming keyboard and confirmation text. The naming screen ran more slowly and needs separate profiling. The build, 430 unit tests, isolated-server test, 50 standalone WebGPU checks and 38 selected PSP tests passed. Later game scenes may use different geometry.

## Screenshots

First title option selected at 2× after skipping the opening. The clouds drifted between captures. The performance change is measured by the counters above.

![Before, Tactics Ogre Japanese title menu with the animated cloud background](./images/2026-12-20-tactics-ogre-orthographic-rows/before.png)

![After, Tactics Ogre Japanese title menu with the animated cloud background](./images/2026-12-20-tactics-ogre-orthographic-rows/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-20
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
