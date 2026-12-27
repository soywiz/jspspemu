# Keep clipping histories for interleaved geometry transfers

## Problem

After the RGB565 blur fix, a Chrome GPU-worker CPU profile of the first HIN race spent about 320 ms of a 3.6-second trace in primitive clipping and its coarse plane tests. The main scene arrives in transfers with around 1,340 batches. Transfers for other passes also exceeded the threshold for the large clipping cache and overwrote its history before the next scene draw.

## Change

Retain the five most recently used clipping histories. Batch counts in the same 32-batch range can reuse a history, and transfers smaller than sixteen batches share a separate range. The existing per-slot comparison of the source bytes, transform, clip registers, topology and indices still decides whether a result can be reused. Each retained history can keep a transfer's vertex buffer alive until eviction or a renderer reset.

## Verification

- The regression alternates three transfers, including two large transfers with different vertices at the same slot. It failed with two histories and passes with the bounded cache. It also checks nearby batch counts, changed input and clearing all histories.
- Slot 4 at 4× averaged 38.5 and 39.7 presented FPS in alternating control and new runs. Measured clipping time fell from 3.73 to 2.64 ms per frame, with about 59 additional full cache hits per frame. The race still runs below its original 60 FPS.
- Game captures at vblanks 53786 and 53850 were byte-identical with both cache layouts.
- The production build, 663 unit tests, 12 player checks and six PSP integration cases for GE culling, clipping and strips passed.

## Execution metadata

- Date — 2026-12-27
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
