# Batch scaled GE texture planes using the WebGPU primitive index

## Problem

The Type-0 disc 1 boss encounter generates over 300,000 WebGPU draw calls in about 4.6 seconds. GE texturing needs separate interpolation coefficients for each triangle. Uploading those coefficients as per-draw uniforms forced separate render commands even when the triangles shared render state.

## Investigation

Two prototypes grouped the triangles while pulling their vertex indices in the vertex shader. One read the coefficient buffer for each fragment. The other sent the coefficients through flat vertex outputs. Grouping reduced the draw count from about 305,000–315,000 to about 159,000–162,000 in representative replays and reduced the geometry and uniform upload volume by about one quarter. Across repeats, neither manual indexing variant showed a consistent frame-rate advantage.

## Change

On adapters that expose `primitive-index`, retain indexed geometry and pack the GE texture plane coefficients into the geometry upload. The fragment shader selects the record by the native primitive index. The existing per-triangle draw path handles adapters without the feature, native pixel coverage and operations that need a fresh destination copy. The CPU still computes the fixed-point coefficients. The new path changes how they get to the shader.

## Verification

- The new Chrome WebGPU regression first failed because the old path made two draws. With native indexing it made one draw, and the 192 × 96 comparison matched separate triangles pixel for pixel.
- The web build, 799 unit tests, 12 server tests, 72 Chrome WebGPU edge tests and five Deno WebGPU fixtures passed.
- Chrome replayed guest vblanks 35318–35575 from slot 2 at 4× with xBRZ. The median wall time per guest vblank fell from 17.40 ms to 17.05 ms across three runs per mode, about 2%. All runs completed the same interval. The short remaining slowdown in the scene keeps disc 1 in `5. slow`.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
