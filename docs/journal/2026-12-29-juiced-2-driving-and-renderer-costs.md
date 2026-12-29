# Measure Juiced 2 over a longer drive

## Driving replay

Replayed 600 guest vblanks after restoring the first HIN race at slot 4 in Chromium with the Wasm backend, 4× rendering and xBRZ. The input held Cross from the fifth vblank and applied analog steering during two intervals. The reference was `e684965f`. The updated renderer used the [numeric pipeline keys](2026-12-29-juiced-2-webgpu-pipeline-keys.md) shipped in `1c44fe3a`.

| 4× replay | Reference FPS | Numeric pipeline key FPS |
| --- | ---: | ---: |
| Cold | 55.84 | 56.17 |
| Warm | 57.04 | 57.84 |
| Turbo | 63.29 | 64.04 |

Each run presented 599 frames, produced zero JavaScript dynarec regions, and reported zero Wasm failures. In the warmed normal-speed run, the updated renderer averaged 52.59 and 57.40 FPS for the first two 120-vblank segments. It reached 59.84–60.21 FPS over the remaining three. The turbo pair had identical final canvas fingerprints. The normal-speed captures differed even between two runs of the reference, so they cannot establish image equivalence along the drive. The [short replay](2026-12-29-juiced-2-webgpu-pipeline-keys.md#verification) matched at both render scales.

## Geometry trials

An unrolled aligned byte comparison targeted the texture and vertex comparisons in the GE profile. A separate trial read float positions as raw words and masked the low eight bits before decoding. It treated a low-payload NaN as a NaN after masking. The reference reached 53.55–56.32 warm FPS at 4× over the original 160-vblank replay. The byte comparison reached 54.06–55.12 FPS, direct float reads reached 54.30–56.01 FPS, and combining them reached 53.95–55.16 FPS. The final canvas matched in all runs. The throughput ranges overlapped and both variants remained experimental.

Two alternating comparisons of xBRZ and disabled texture scaling at 4× measured 54.67–55.82 warm FPS with the default and 55.60–56.24 FPS with scaling disabled. Each setting reproduced its own final fingerprint, and each run generated zero JavaScript dynarec regions. Texture reconstruction is a small part of the remaining slowdown in this checkpoint.

The production player identified itself as `1c44fe3a` in Chromium and loaded slot 4 at 4× through Quick Load without page or worker errors. Juiced 2 remains in the slow category.

## Execution metadata

- Date 2026-12-29
- Provider OpenAI
- Model Unavailable (not exposed by runtime)
