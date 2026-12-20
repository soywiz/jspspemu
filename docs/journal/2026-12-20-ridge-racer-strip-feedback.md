# Share the blend destination across disjoint strip triangles

## Problem

Ridge Racer drew a ring with a 66-vertex screen-space strip into a 64×64 RGB565 surface. The GE multiplied the destination by twice the source alpha and dithered the result. At 2× the renderer interrupted the pass to copy 128×128 pixels for each of the 64 triangles. In 75 presented frames, Chrome recorded 4,800 copies.

## Change and rationale

[PPSSPP](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/GPU/Common/GPUStateUtils.cpp#L965-L977) discusses clamping when approximating doubled factors. [Jpcsp](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/graphics/shader.frag#L856-L874) applies the doubled factor to the corresponding input. The existing shader already handles this case. A single destination copy for the entire strip would be incorrect because its last triangles overlap the beginning.

For short through-mode strips with integer positions, test the expanded triangles for a separating edge against each triangle in the current group. Share a destination copy until an overlap needs the previous group's result. Keep the existing blend shader and dither order. Limit the pairwise test to 64 triangles. Precise mode, projected geometry, skinning, morphing and per-triangle texture planes keep their previous paths.

## Verification and limits

- The WebGPU regression first got four copies instead of one. A flat strip now uses one, and adding a fold gives two. The test compares the rendered region against precise mode and checks that the overlap darkens twice.
- Build, 408 unit tests, isolated-server test, 44 WebGPU tests and 12 PSP graphics tests passed.
- A 2.12-second interval in Chrome recorded 188 feedback copies and 93 presentations. Counting can start or stop partway through a frame. The HUD read 45 FPS during acceleration and 49 when braking. A separate palette read still downloads a framebuffer every frame.

## Screenshots

Same standing start on Seaside Route 765 at 2×, with both workers enabled. The other cars are moving away. Check the instrument cluster in the lower right.

![Before, Ridge Racer with the circular tachometer and the car at rest](./images/2026-12-20-ridge-racer-strip-feedback/before.png)

![After, Ridge Racer with the circular tachometer and the car at rest](./images/2026-12-20-ridge-racer-strip-feedback/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-20
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
