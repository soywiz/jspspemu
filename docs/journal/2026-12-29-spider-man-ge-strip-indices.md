# Keep GE strip connectors at the index buffer boundary

## Investigation

The 4× Spider-Man 3 combat checkpoint still spent 478–509 ms inside 378 synchronous GE enqueues after the Wasm dot change. In four matched Chromium replays, 463–492 ms elapsed between posting the request and entering the GE handler. The handler itself spent 6–7 ms, and the CPU resumed 9 ms after publication in aggregate. The time before entering the handler overlapped 408–427 ms of list execution, including 242–254 ms of draw encoding. These intervals are nested. The primitive census counted over three million unindexed strip commands per replay, including the lead-in, with three-vertex strips particularly common. [Previous GE measurements](2026-12-29-wasm-zero-vector-dots.md)

## Change

Reserve space for a strip's degenerate connectors and sequential vertex indices together. Fill both using local write offsets. A standalone parity index, used by a continued strip, also reserves its slot. Writing that index when the buffer was full previously dropped it, after which the next reserve copied a zero into its place. The tests compare the combined fast paths with separate guest strips for mixed primitive types, winding and continuations. [PSP continuation fixture](../../data/pspautotests-disabled/tests/gpu/primitives/continue.cpp)

## Verification

- The new boundary regression previously produced `0,1,0,2,3,4` and now produces `0,1,2,2,3,4`. Existing tests verify the winding of combined strips across cull changes and capacity growth.
- The production build, 1,255 unit tests and 12 serving tests passed. Eight PSP primitive fixtures passed in Wasm and the interpreter.
- Six warmed Node samples of 3.2 million strips gave medians of 53.87 and 48.02 ms for the previous and combined paths. The index checksum matched.
- All 12 browser replays produced 378 enqueues, 126 timed presentations and the same final canvas fingerprint. Warm control windows took 2.48–2.55 s and candidate windows took 2.44–2.66 s. The replay shows overlapping timings and the scene remains below real-time speed. No timed vblank interval exceeded 33.4 ms.

## Execution metadata

- Date: 2026-12-29
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
