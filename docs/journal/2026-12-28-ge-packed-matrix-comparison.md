# Compare packed GE matrices in one pass

## Problem

The Type-0 disc 1 boss checkpoint made about 160,000 calls to `setMatrices` over 257 guest vblanks. Most batches reused the projection, view, and world transforms. The driver invoked a typed-array callback for each element of all three matrices on those draws.

## Change

Compare the 4×4 projection directly. Compare the packed 4×3 view and world values together using the existing indices into the expanded matrices. On a changed input, expand the matrices and multiply them with the same GE arithmetic and rounding as before.

## Investigation

- At 4× with xBRZ, a profiled warm replay spent about 390 ms preparing texture planes and 125 ms checking matrices, including calls with changed matrices. The renderer waited about 55 ms for the preceding GPU fence groups and had no mapped framebuffer readbacks. These timings are nested and some CPU and GPU work overlaps.
- Disabling xBRZ at 4× and running 2× with xBRZ shifted GPU fence timings, but the measured section still took roughly 5.7 s cold and 4.5–4.6 s warm. Lowering the resolution was unnecessary for this optimization.
- Reusing the clipping path's four-coordinate transform for texture plane preparation increased that work from 398–401 ms to 444–452 ms on warm replays. The texture path uses only X, Y, and W, and computes X and Y only after checking W. The current projection path remains in use.

## Verification

- The regression observed nine calls to the typed-array iterator before the change and zero afterward. It checks that changing each of the three guest matrices updates the resulting transform.
- With the final bundle, three warm runs at 4× with xBRZ took 122–129 ms in `setMatrices` with the previous code and 72–75 ms with the direct comparison. The whole render worker draw path took 1.35–1.40 s and 1.31–1.35 s, respectively. Total replay durations overlapped both warm and cold. Each run started from the existing slot 2 checkpoint at guest vblank 35318 and stopped on the first observation at or after 35575.
- The web build, 824 unit tests, 12 server tests, and six Deno WebGPU fixtures passed. The fixtures covered triangle lists and strips, texture projection sources and normals, mipmap selection, and indexed framebuffer reads.
- Type-0 remains slower than real time on a fresh CPU worker.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
