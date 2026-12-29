# Reuse unchanged GE render target coverage

## Problem

In the Spider-Man 3 combat replay, matrix and texture changes repeatedly started GE batches that drew to the same color and depth ranges. An instrumented build visited this tracking path 168,477 to 173,812 times per replay including the lead-in. About 98.1% of the calls could reuse the preceding coverage.

## Change

Reuse the preceding unbounded draw's coverage when the framebuffer, depth, drawing bounds, sprite mode and VRAM translation inputs match. A draw with its own destination bounds or a batch reset invalidates that reuse. The existing range union and overlap checks still handle changes to the inputs.

## Investigation notes

Two preliminary A/B runs showed a small warm improvement. A separate four-way test compared the direct register checks with a loop over register indices and an early return in the range union. Matched warm medians were 2,506 ms for the control, 2,426 ms for direct checks, 2,520 ms for the loop, and 2,449 ms for the range union. One candidate cold replay and one control warm replay were excluded because their final image hashes differed. The final comparison used the production code and the same CPU backend revision in both builds.

## Verification

- Chrome with WebGPU at 4× and xBRZ, explicit Wasm, turbo, and Spider-Man 3 slot 1. Timed vblanks 8818–8944. All 12 replays matched 126 presentations, 378 successful enqueues, and the final canvas hash. The first-load median moved from 2,630 ms to 2,589 ms and the reload median from 2,479 ms to 2,462 ms. No JavaScript dynarec regions were recorded. This scene remains below 60 FPS.
- The new regression failed before the change on redundant depth range mapping. It now covers repeated draw state, widened scissor bounds, VRAM translation, per-draw destination bounds and batch reset.
- The build, 1,280 unit cases, and 12 serving checks passed. Seven PSP integration fixtures passed with each of Wasm and the interpreter, including render targets, EDRAM translation, overlapping transfers and primitives.

## Execution metadata

- Date 2026-12-29
- Provider OpenAI
- Model Unavailable (not exposed by runtime)
