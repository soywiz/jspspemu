# Preserve host Wasm padding when restoring a savestate

## Problem

The [reciprocal-square-root prototype](2026-12-28-spider-man-wasm-vector-saturation.md) matched the scalar helper in isolation, then produced different pixels after loading the Spider-Man 3 combat save. The worker trace found that every table lookup used zeroed coefficients. The coefficient table lived after the bytes reported by `savedBufferLength`. Encoding stopped at that boundary. Decoding cleared the whole backing buffer before restoring the saved pages.

## Change

Restore each buffer through a view limited to the length declared in the savestate. The restore still zeroes missing pages within that range. The Wasm worker keeps the memory it owns beyond the saved guest bytes. The savestate format and page offsets are unchanged.

## Verification

- The existing worker interchange test now checks the host padding while loading a legacy shared-buffer save into shared Wasm memory, and again while reloading a Wasm save after changing the padding. It failed on the original decoder because the first load cleared the padding. All 38 focused savestate tests passed.
- Replayed the combat save twice with the corrected decoder and the instrumented prototype. Each measured window ran 366,018 native reciprocal-square-root calculations with zero mismatches against the JS helper. Both replays matched the baseline's 378 enqueues, 156 presentations and final captured pixels.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
