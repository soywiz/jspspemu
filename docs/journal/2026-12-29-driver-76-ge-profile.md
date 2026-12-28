# Profile the GE while driving at 4×

## Investigation

Chrome replayed slot 4 of Driver 76 (Europe) at 1920 × 1088 with xBRZ textures and Wasm CPU execution. Each run covered guest vblanks 13293–13593 with the same acceleration and steering input. The first run presented 297 frames in 5.960 s. The warm run took 5.360 s (55.4 FPS) and warm turbo took 5.283 s (56.2 FPS). The profiler run took 5.550 s. These runs compiled zero JavaScript CPU regions and opened no runtime dialogs.

The CPU profiler attributed 2.213 s of wait samples to `sceGeListSync`. On the GE worker, sampled self times included 387 ms in list dispatch, 213 ms in palette loads, 181 ms in draw preparation, 137 ms in bounding tests and 116 ms in texture fingerprints. The workers overlap and their timings represent different parts of the same replay.

## Verification

- Compared per-byte palette fingerprints against a word-at-a-time version and a cache keyed by palette slice within an immutable render submission. All runs presented 297 frames. Warm turbo controls took 5.331–5.471 s, the word version took 5.308–5.410 s and the cached version took 5.409–5.454 s. The intervals overlap, so both versions were retired.
- Replayed the same 300-vblank window at 4× after the Wasm comparison change, alternating xBRZ texture filtering and texture filtering off. Warm turbo runs took 5.353–5.478 s with xBRZ and 5.317–5.402 s with filtering off. Each run presented 297 frames and compiled zero JavaScript regions. The intervals overlap and both modes stayed below 60 FPS.
- Tried using the GE bus for `BOUNDINGBOX` positions and indices. The regression with dirty CPU lines passed after the change. The PSP hardware capture `gpu/bounding/vertexaddr` then reported the indexed box as visible in both Wasm and the interpreter, where the capture expects it to be culled. The unchanged Wasm bundle passed the same capture. The fixture writes through cached pointers and has no explicit writeback before that check. The PSP bus lacks CPU cache snooping, so the discrepancy needs a controlled hardware test of positions and indices with and without explicit writeback. The trial was retired. [PSP cache documentation](https://www.ppsspp.org/docs/psp-hardware/cpu/caches/) · [PSPSDK graphics documentation](https://pspdev.github.io/pspsdk/group__GU.html)
- Driver 76 remains in `5. slow`. The replay covers one stretch of the opening route.

## Execution metadata

- Date 2026-12-29
- Provider OpenAI
- Model Unavailable (not exposed by runtime)
