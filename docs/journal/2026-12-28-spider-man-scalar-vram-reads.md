# Skip the VRAM handler for unowned scalar reads

## Investigation

After [recycling GE register pages](2026-12-28-spider-man-ge-context-pages.md), profiling the first combat replay at 4× attributed about 46 ms of CPU worker samples to the split GE worker's VRAM access handler. Each scalar VRAM read called the handler, which then looked up the physical page's ownership. Scalar stores already did the ownership check before calling it.

An [earlier direct Wasm load trial](2026-12-28-spider-man-enqueue-during-render.md) exposed the shared ownership flags to compiled blocks and increased cold replay time. This change keeps the compiled memory path and uses the existing scalar access check in the shared memory implementation.

## Change

Scalar reads and writes share the same physical page check. An aligned access fits in one page, and the check observes the live GE flag on every access. The handler still resolves flagged pages, locally deferred writes, and configurations without a shared page table. Range and rectangle reads use their existing paths.

## Verification

- The new regression failed on the clean-page handler assertion before the change. It covers byte, halfword and floating-point reads, the uncached alias, the translated VRAM mirror, a live ownership change, a locally deferred write and a handler without a page table.
- The initial six-launch Chromium comparison used the European Spider-Man 3 combat save, 4×, xBRZ, the JavaScript backend and the same input from vblank 8818 through 8944. The warm median fell from 2,751 to 2,658 ms. Cold medians were 2,967 and 2,973 ms. All windows matched 378 enqueues, 156 presentations and the final captured pixels.
- Reversing the order and using the production bundle moved the warm median from 2,761 to 2,657 ms, about 3.9% higher throughput. The cold median stayed near 2,973 ms. The same enqueue, presentation and pixel checks passed in all 12 windows. The warmed scene still takes longer than its approximately 2.10 seconds at the original rate.
- The web build, 1,000 unit tests and 12 launcher checks passed. Eight PSP memory, transfer and GE context fixtures passed in each of the interpreter, JavaScript and Wasm modes.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
