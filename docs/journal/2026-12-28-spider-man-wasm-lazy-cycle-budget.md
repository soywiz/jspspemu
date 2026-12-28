# Calculate the Wasm cycle budget after the entry lookup

## Change

The executor passes the guest clock into the linked Wasm cache. The cache looks up the current PC before reading a clock budget. When a block can run, the clock compares its timer distance with the dispatch cap in clock units. It divides and rounds only when the timer is close. Callers with an explicit instruction budget continue to pass that value directly.

## Verification

- The regression checks that an uncompiled PC makes no clock query, that a due timer prevents a compiled dispatch, and that running the timer makes the same block eligible. It also checks upward rounding with the CPU set to 333 MHz. Before the change the clock-aware dispatch test failed the budget query assertion.
- In the first Spider-Man 3 comparison at 4× with xBRZ, the matched reload median was 2,598 ms for the control and 2,492 ms for the deferred budget combined with the [reused unwind signals](2026-12-28-spider-man-cpu-unwind-signals.md). The first-load medians were 2,850 and 2,733 ms. One budget-only reload produced fewer frames and was excluded.
- The 12-launch repeat measured first-load and reload medians of 2,804 and 2,509 ms for the control, 2,756 and 2,491 ms for the deferred budget alone, and 2,684 and 2,447 ms for the combination. The combined reload median used one matched sample. Three of the 24 windows failed the enqueue or presentation checks and were excluded. The other windows matched the reference image and counts.
- A separate prototype kept short blocks with a statically recognized syscall successor in the JavaScript dynarec. It took 2,497 ms on reload by itself and 2,475 ms when combined with the other changes. The repeat was faster with the deferred budget and reused signals alone, so the emitter keeps the existing block eligibility.
- The final Chromium builds combined the two published changes and used the same revision for the control. Across eight balanced launches, the first-load median fell from 2,761 to 2,669 ms (3.3%) and the reload median fell from 2,486 to 2,446 ms (1.6%). One control reload presented 155 images instead of 156 and was excluded. All 15 matched windows had 378 enqueues and byte-identical images. The combat replay remains slower than its roughly 2.10 seconds at the original rate.
- The web build passed. After incorporating the upstream SAS waveform change, the full suite passed with 1,060 unit cases and 12 serving cases. All 15 selected CPU, cache, interrupt, timer, callback, scheduling, and GE integration cases passed in JavaScript, interpreted, and experimental Wasm runs.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
