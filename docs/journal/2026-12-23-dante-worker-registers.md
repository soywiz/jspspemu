# Share registers for one CPU dispatch

## Problem and investigation

Dante's Inferno still spent much of the opening fight switching between linked Wasm blocks and generated JavaScript. The [first pass](2026-12-23-dante-cpu-polling.md) removed some exits, but each remaining transition still copied general, floating point and vector registers. Turning off linked blocks helped on the original build and would have lost the gains on long runs of compiled code.

## Change

The [executor](../../src/core/cpu/cpu_executor.ts) borrows register views from the [worker block cache](../../src/core/cpu/cpu_wasm_blocks.ts) once per synchronous slice. JS and Wasm use the same integer and float aliases. Each thread gets its own arrays back on return or exception. A per-memory guard keeps recursively dispatched threads on their own registers. The other CPU backends retain their existing layouts.

## Verification and limits

- The new nested dispatch test failed with the previous separate views. It now exercises the JS fallback, a child exception, resumption, exact register bits and a parent exception. All 30 standalone CPU cases, the build, 614 unit cases and 95 PSP cases for scheduling, callbacks, scalar and vector operations passed.
- Interpreter and Wasm runs each passed 53 of 54 thread cases at first. The interpreter differed on VBlank order in scheduling and Wasm differed on the wake point in termsuspended. Both cases passed in isolation on the previous and current versions. This leaves timing variability under load unresolved.
- In the same Chrome slot 1 comparison at 4× the first 5.8 seconds went from 135 to 158 presentations. With per-draw instrumentation removed, the game presented 306 frames in 10.847 seconds (28.2 FPS) and advanced 459 VBlanks or 7.66 seconds of PSP time. The scene still runs below real time. These measurements cover the opening fight only.

## Execution metadata

- Date — 2026-12-23
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
