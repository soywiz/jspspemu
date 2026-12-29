# Schedule decoded texture cache eviction

## Problem

The first HIN race submits roughly ten GE batches per vblank. Every submission traversed the decoded texture cache to invalidate prior submission matches and find entries old enough to evict. Nearly a million entries were visited across a 360-vblank replay.

## Change

Use the last-used submission number to decide whether packed texture ranges have already been validated. Track the earliest possible expiration and sweep only when that submission arrives. An entry still expires after 120 inactive submissions. The sweep accounts for textures touched since the previous deadline. The existing byte and palette checks still run on the first use in a new submission.

## Verification

In the two warm Chrome replays at 4× with Wasm and xBRZ, the reference visited 976,934–979,474 entries in 11.6–11.8 ms. The candidate visited 11,135 entries in 1.3–1.4 ms. All captures at vblank 54116 matched, and all runs presented 359 frames and generated zero JavaScript dynarec regions. Overall warm performance overlapped at 57.36–58.61 FPS for the control and 58.49–58.56 FPS for the candidate. Juiced 2 remains in the slow category.

The regression fails on the original 121 sweeps. It checks that an unused texture expires on schedule, a texture touched during the interval survives, and later sweeps release the remaining resources. Existing cache tests exercise texture changes, palette versions and renderer restores.

The web build passed, along with 1,302 unit tests, 12 serving tests and five focused PSP graphics fixtures on each of Wasm and the interpreter. The earlier Wasm revision under the full-suite run passed all 818 integration cases. The earlier full interpreter run reached integration and ended without a summary when the task was interrupted.

## Other trials

Two prototypes processed runs of matrix commands directly from the GE bus. A 96-list differential check matched the reference register and draw checksums, including stall boundaries and edits to commands the GE had yet to fetch. In the synthetic benchmark, processing 2.46 million commands took 19.9–21.6 ms after warmup against 28.1–29.2 ms in the reference. In the real race the basic prototype spent 1,829–1,881 ms in the warmed GE list runner after subtracting nested renderer calls, versus 1,802–1,804 ms in the controls. Both variants stayed experimental.

Recycling GE return records and tabulating rasterizer reciprocal coefficients also gave overlapping throughput. The reciprocal check matched 1,376,256 inputs. A separate cold trace counted 409 decoded mip levels during the first 40 vblanks. Allocation, decoding and synchronous uploads accounted for about 15 ms in total. The directly measured texture work can explain only part of the longest cold interval.

## Execution metadata

- Date 2026-12-29
- Provider OpenAI
- Model Unavailable (not exposed by runtime)
