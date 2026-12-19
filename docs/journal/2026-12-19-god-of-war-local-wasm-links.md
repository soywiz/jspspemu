# Link branches inside a compiled CPU region

## Problem and investigation

A temporary counter in every Wasm block measured 117.4 million guest instructions and 15.5 million dispatches per second in Attica. The most active block was scalar FPU code at 0x088130c0. A first counter with only 16,000 slots missed most instructions. An expanded scratch area accounted for the exact number of retired linked instructions. An indirect tail call still performed a table lookup and did not improve the fight.

## Change

Record fixed branch targets until module assembly and emit direct Wasm tail calls for targets compiled in the same module and owned by the same invalidation region. The callee still checks PC and budget. Register jumps and cross-region calls use the dispatcher. Engines without tail calls keep the table path.

## Verification and risks

A new collision test failed before linking and now completes the original branch despite a second region occupying the dispatch slot. Invalidating the first region preserves the second. Build, 280 unit tests, server checks, 27 normal and interpreted PSP cases and nine Wasm cases passed. A prototype with direct links used around 14 ms of main game thread time per swap in combat. Timing fluctuates with combat actions and compilation. Speedups are limited by the number of local edges and which blocks land in one module.

## Execution metadata

- Date: 2026-12-19
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
