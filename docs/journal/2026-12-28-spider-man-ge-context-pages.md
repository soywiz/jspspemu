# Reuse register context pages in the GE worker

## Problem

The [draw-parameter investigation](2026-12-28-spider-man-ge-draw-parameters.md) measured more than 170,000 register contexts in a Spider-Man 3 combat replay and its lead-in at 4×. The worker copied each 2 KiB context into a page. Every draw-buffer reset discarded the allocation cursor, so the next submission created fresh pages even when the renderer had already finished with the previous ones.

## Change

The GE worker now reuses the 8 KiB and 64 KiB pages after the decoder resets and the last renderer transfer releases them. The idle pool retains at most four small pages and 64 large ones. Each capture still copies all 512 words into its own slice of a page. A retained transfer keeps the original register values for redraws, and serializing a transfer copies those values into the savestate's own buffer.

An alternate version also retained the typed-array views. In the same comparison, median warm replays took 2,788 ms with pooled views and 2,754 ms with page reuse alone. Cold medians were within 2 ms of each other. The simpler version retains only the backing pages.

## Verification

- Replayed guest vblanks 8818–8944 from the same save and input in Chromium on Apple Silicon, using the JavaScript dynarec, 4× render scale and xBRZ. The preliminary page-reuse variant reduced median elapsed time from 3,099 to 2,996 ms on the first load and from 2,828 to 2,754 ms on the second load within the same launch.
- Repeated the comparison with the final worker in candidate, control, control, candidate order. Median elapsed time went from 3,077 to 2,947 ms on the first load and from 2,857 to 2,729 ms on the second load. The benchmark checked 378 enqueues, 156 presentations and identical captured pixels on every replay. The combat still ran below full speed.
- Across each first load and replay, page allocations fell from 6,275 to 32 and cumulative page bytes fell from 375,226,368 to 1,982,464. The two workers still copied the same register values. These counts measure cumulative allocations, including the lead-in, and do not measure peak process memory.
- The regression covers two transfers retaining the same pages, a second live set of registers, and serialized data remaining intact after page reuse. It failed against the original allocator at the first page-reuse assertion. The unit suite, 12 launcher checks, nine GPU PSP autotests, and 121 focused WebGPU checks passed with the change.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
