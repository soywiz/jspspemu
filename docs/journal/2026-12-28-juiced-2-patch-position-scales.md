# Reuse exponent scales during GE patch tessellation

## Problem

The first HIN race in Juiced 2 still runs below full speed at 4×. The GE-worker profile attributed about 168 ms of exclusive sample time in a six-second trace to cubic patch evaluation and position interpolation. Each floating-point interpolation recomputed its power-of-two grid and divided both inputs by it.

## Change

Precompute the GE grid spacing and its reciprocal for each float32 exponent. Multiply by the reciprocal before the existing truncation, interpolate the same integer values, and scale the result back. The two tables occupy 4 KiB.

## Verification

- The new mixed-exponent Bézier regression found 78 scale calculations on the old path. The current path avoids them and gives the same center position across large, negative and subnormal control values.
- A Node.js arm64 benchmark matched one million float32 pairs across both implementations. The median for 1.2 million interpolations fell from 38.85 ms to 24.64 ms.
- Replayed guest vblanks 53786–53946 from slot 4 in isolated Chrome at 4× with xBRZ and the JavaScript dynarec. Four alternating samples per mode in the final build measured medians of 3.466 s before and 3.374 s after, a 2.7% reduction. The game captures at the end of the replay matched pixel for pixel. The guest still runs at roughly 79% of real time in this interval, so the ISO stays in `5. slow`.
- The web build, 863 unit tests, 12 serving tests and six PSP graphics fixtures passed. The fixture set includes Bézier, spline, exact curves, RGB565 blending, render-target copying and 2D filtering precision.

## Investigation notes

A through-mode textured patch cache reused about 188–189 of 570 meshes per replay. Its median was 3.455 s alongside a 3.392 s control, so the change was discarded.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
