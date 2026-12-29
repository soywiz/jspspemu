# Retest the combined Wasm VRAM changes in Spider-Man 3

## Verification

Compared the published `35168ca7` build with `d62d400b`, before the direct VRAM loads and narrow stores. Both builds used explicit Wasm, Chrome with WebGPU at 4× and xBRZ, and the same input from the European slot 1 combat checkpoint. The timed interval covered guest vblanks 8818–8944.

With turbo enabled, the median first restore took 2,590 ms on the earlier build and 2,413 ms on the published build. The reload median moved from 2,464 to 2,252 ms, equivalent to about 51 and 56 FPS across the fixed combat window. Twenty-three of 24 windows matched 126 presentations, 378 successful enqueues, and the final canvas hash. One published-build reload with a different final image was excluded. All runs generated zero JavaScript dynarec regions.

At normal speed, the first-restore median moved from 2,609 to 2,398 ms and the reload median from 2,483 to 2,285 ms. All 12 windows matched the same presentation count, enqueue count and final canvas hash. The current reload median represents about 55 FPS across the scene.

The full suites at `24bf4850` passed 816 integration cases each with explicit Wasm and the interpreter. The published build passed 1,288 unit cases, 12 serving checks, and eight targeted PSP fixtures on each backend. Spider-Man 3 remains in the slow category.

## Execution metadata

- Date 2026-12-29
- Provider OpenAI
- Model Unavailable (not exposed by runtime)
