# Cancel Wasm demand compilation after code invalidation

## Problem

The CPU checked Wasm reservations before installing a completed batch. When a savestate restore or an overlay change invalidated every entry in an in-flight batch, the compiler worker could still decode and emit its old instructions ahead of requests for the current game state.

## Change

Associate each in-flight demand batch with an abort signal. A full instruction-cache reset cancels every outstanding batch. A partial invalidation cancels a batch only when none of its entry reservations survive. Mixed batches can still install or retry their live entries. Keep the existing shared cancellation flag between workers and separate the decision to read resume artifacts from the presence of a flag. A stale compiler reply cannot disable the compiler or populate the new cache. In environments without shared memory, the CPU still discards cancelled replies.

## Verification

- The new regression failed before the change because the demand request had no cancellation flag. The corrected test changes the guest code, exercises partial and full invalidation, injects a stale error, and executes the new block on Wasm. It also checks that a separate, unchanged batch survives partial invalidation. The existing resume tests verify that cancelling a warmup does not cancel demand compilation.
- In three runs per browser, a diagnostic gate held 24 obsolete requests before an instruction-cache reset and one current request. The production compiler worker entered all 25 requests on the control and only the current request on the candidate. The new block returned 42 with no JavaScript dynarec compilations in every run.
- In this synthetic backlog, time from releasing the worker to installing the new block was 17.06–17.20 ms before and 6.44–7.26 ms after in headless WebKit. Chromium measured 11.43–11.66 ms before and 4.52–4.84 ms after. These measurements were collected while a local integration suite ran and describe this deliberately queued workload.
- Two MediEvil Crypt restores in headless WebKit at 4× presented 138 images across 140 guest vblanks each. The first restore reached 55.35 FPS and had a 150.56 ms maximum interval. The repeat reached 58.94 FPS and had a 20.10 ms maximum. Both used the dedicated compiler worker with zero generated JavaScript regions and zero Wasm failures.
- The production build, 1,822 unit tests, and 15 server checks passed. Five focused PSP fixtures passed on both Wasm and the interpreter. They cover instruction-cache invalidation, conditional branches and delay slots, data-cache behavior, and line rendering.

## Execution metadata

- Date 2026-12-31
- Provider OpenAI Codex
- Model Unavailable (not exposed by runtime)
