# Measure large VRAM invalidation batches on the GE worker

## Investigation

The Spider-Man 3 combat replay at 4× and xBRZ carried 364,370 exact CPU dirty ranges into the GE worker in 510 packed messages on the second load, including the lead-in. Each message arrived with about four pending GPU snapshots and thousands of already recorded ranges. None of the packed messages intersected the bounding interval of a pending snapshot. Applying the packed ranges took 23.6 ms on the worker. Prefetching GE commands took 3.4 ms across 173 lists and captured 1.95 million words. The instrumented replay matched the reference image, 378 enqueues, and 156 presentations.

## Verification

The prototypes skipped per-range ownership checks when the sorted packed batch was disjoint from all GPU snapshots. One reused the existing dirty range insertion. Another merged the input and existing intervals into a new list. A third walked both lists in address order and updated the existing list in place. The comparison used eight balanced Chromium launches with one first and one second load per launch.

| Invalidation route | First-load median | Second-load median |
| --- | ---: | ---: |
| Current path | 2,602 ms | 2,336 ms |
| Ownership check per batch | 2,724 ms | 2,377 ms |
| Merge into a new list | 2,633 ms | No matching windows |
| Merge into the existing list | 2,615 ms | 2,340 ms |

Both second loads with the new list submitted only 372 lists and presented 154 images. One second load with the in-place merge presented 155 images and was also excluded. The other 13 windows matched the reference image and counts. The batch variants did not improve the matched replay timings, so the existing ownership checks and range tracking remain in use.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
