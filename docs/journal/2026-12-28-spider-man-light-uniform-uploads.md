# Upload only the lights referenced by each draw

## Problem

The [GE profile](2026-12-28-spider-man-enqueue-during-render.md) showed that GPU buffer uploads still cost time in the first Spider-Man 3 combat encounter at 4×. The linked renderer uploaded all four light descriptions for lit draws even when every light was disabled. A probe found 101,168 such uploads in a save restoration and 126-vblank replay. Environment mapping can still use a disabled light as a direction vector.

## Change

Move the light enable bits into the common draw parameters. The vertex shader visits enabled lights in ascending GE register order before reading their descriptors. The CPU writes only the descriptors used for lighting or environment mapping. Without skinning, each draw uploads through its last referenced light, or through the common parameters when it references none. Skinned draws still upload the bone matrices at the end of the layout. Compared the lighting and shade-map rules with [PPSSPP at 29f0a23](https://github.com/hrydgard/ppsspp/blob/29f0a23/GPU/Software/Lighting.cpp) and [Jpcsp at 00ac4d6](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/graphics/shader-common.vert).

## Verification

- Both changed regressions failed before the change. They check uniform offsets with skinning, a transition from one enabled light to none, and environment mapping that reads a disabled light.
- For matched replays, median uniform uploads fell from 256,589,056 to 204,268,544 bytes, a reduction of 20.4%.
- Across two balanced Chromium comparisons, the warm median fell from 2860 to 2829 ms for the 126-vblank window, a 1.1% throughput gain. The cold median fell from 3070 to 3045 ms. All 14 matched samples had 378 enqueues, 156 presentations and byte-identical captures. Two windows with fewer presentations were excluded. The game remains below nominal speed in this scene.
- The production build, 954 unit tests, 12 serving tests, 121 WebGPU renderer tests and eight PSP graphics fixtures passed. The fixtures covered lighting, shade mapping, specular color, transforms, coverage, near clipping and textures.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
