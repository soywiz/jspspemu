# Classify vertices behind the GE near plane without a screen transform

## Investigation

A Chromium replay of the first HIN race at 4× sent about 1.65 million vertices through the precise clipping path in 159 presented frames. About 1.39 million were behind the near plane. The GE uses their signed clip flags and skips the viewport range check for depth-clamped points, lines and triangles. The screen-bound shortcut for a positive W could not handle most of these vertices.

A direct exponent lookup made a million viewport additions about 2.2 times faster in Node. It had overlapping 4× replay timings. Deferring the flags allocation and prechecking viewport bounds also had overlapping replay timings. A prototype rejected batches with every bounding box behind the near plane. Its warm runs reached 52.40–52.57 FPS against 50.66–51.70 FPS in its controls. The point-by-point path achieved a similar range with fewer changes to the cache and traversal.

## Change

When depth clamping permits the near-plane shortcut, classify a vertex from the coarse transform if it is behind the near plane and each signed plane comparison is outside the error margin. The checks use twice the per-coordinate margin for differences involving two components. They consider both signs of W so the side and far flags remain correct behind the camera. Vertices near a boundary and sprite endpoint pairs use their existing clipping paths.

## Verification

- The new geometry test preserves the common side-plane rejection when a vertex is behind the near plane. It also checks the precise transform when a vertex touches a side plane with negative W. The old code performed one precise transform where the optimized path performs zero. All 266 focused GPU unit tests passed.
- A separate headless comparison checked the clipped index sequences, primitive types and near flags for 16,384 generated batches with 1,048,576 positions. It exercised signed viewports, exceptional matrices, indexed primitives and sprites. The output matched the old clipper.
- In two alternating Chromium comparisons from slot 4, every 4× replay presented 159 frames at vblanks 53756–53916. Final canvas fingerprints matched, and each run generated zero JavaScript dynarec regions and reported zero Wasm failures. In the warm measurement, precise vertex transforms fell from 1.64–1.65 million to 263–265 thousand. Timing one in four clipping calls gave 97–101 ms in the controls and 87–90 ms with the new path. End-to-end throughput still overlapped and the race remains below 60 FPS.
- The production build, all 1,294 unit tests and all 12 serving tests passed. Eight focused PSP fixtures passed on each of Wasm and the interpreter. They cover near-plane and viewport boundaries, culling, raster coverage, fans, strips, and rectangles.
- The separate full interpreter run on the earlier published revision completed with 817 of 817 integration checks, 1,293 unit tests and 12 serving tests.

## Execution metadata

- Date 2026-12-29
- Provider OpenAI
- Model Unavailable (not exposed by runtime)
