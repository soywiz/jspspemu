# Reduce texture plane setup cost in Type-0 combat

## Problem

The Type-0 disc 1 boss encounter in the plaza dropped to 15–19 presented FPS for several seconds at 4×. Slot 2 restores the encounter at guest vblank 35318. The PSP clock also advanced more slowly than wall time, so the drop affected game speed.

## Investigation

One replay presented 158 frames in 7.23 seconds. It encoded roughly 371,000 draw calls and 4,445 WebGPU submissions. The instrumentation recorded zero synchronous color downloads or destination feedback copies, which ruled out the readback bottleneck found in the opening plaza. In a separate diagnostic replay, bypassing GE texture planes raised presentation from 22.2 to 25.2 FPS. That experiment changed texture interpolation and LOD, so it only established the cost of the path.

## Change

Select the GE triangle's interpolation anchor with comparisons and reuse the projection matrix and per-triangle scratch storage. Keep the existing coefficients and overflow checks. Calculate triangle expansion only when the rasterizer uses native coverage or precise blending.

## Verification

- The regression fixture checks the edge orientation and fixed-point coefficients for vertex height and anchor ties. It reported six sorts before the change and passed afterward.
- The web build, 783 unit tests, 12 server tests, and six Deno WebGPU fixtures passed. The GPU cases cover triangles, triangle strips, triangle fans, rectangles, rotated textures and mipmaps.
- At 4× in Chrome, instrumented setup took 3.20–3.29 microseconds per generated triangle before the change and 2.34–2.46 afterward across 6.5-second replays. The warmed patched replays reached 24.4 presented FPS and advanced about 5.37 seconds of guest time. The first replay after a page load measured about 19 FPS, and the warmed replay remained below full guest speed. Disc 1 remains in `5. slow`.

## Execution metadata

- Date — 2026-12-27
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
