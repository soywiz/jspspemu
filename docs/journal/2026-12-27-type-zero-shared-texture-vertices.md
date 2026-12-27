# Reuse texture interpolation vertices in connected GE primitives

## Problem

Type-0 disc 1 at 4× still slows down as the boss encounter starts. A first-load trace recorded 4 FPS in the initial interval and 15–24 FPS in the next intervals. WebGPU pipeline creation calls returned in under a millisecond in total, so their synchronous JavaScript time did not explain the stall. This timing does not measure asynchronous driver compilation. A separate xBRZ shader experiment staged source texels in workgroup memory. It produced identical output in the test textures and was generally slower on the Apple M1 Max.

## Change

Cache the screen position and texture coordinates for each shared vertex within one strip or fan. The cache is cleared at the start of every connected draw that uses it. Triangle lists still use the existing path. Each triangle retains its own GE interpolation coefficients and winding.

## Verification

- The regression used to transform all six strip indices. It now transforms four, matches the two standalone triangles, and rereads the data when a vertex changes before the next draw.
- The Type-0 boss replay exercised about 39,000 eligible strips over 4.6 seconds. Reuse reduced roughly 236,000 transforms to 157,000. In two paired Chrome measurements, measured setup time fell from 172–184 ms to 155–159 ms. Presentation moved from 26.0–27.6 FPS to 26.7–28.0 FPS. These were warmed runs of slot 2, using 4× rendering and xBRZ.
- The web build, 793 unit tests, 12 server tests and four Deno WebGPU fixtures passed. The first-load slowdown remains open.

## Execution metadata

- Date — 2026-12-27
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
