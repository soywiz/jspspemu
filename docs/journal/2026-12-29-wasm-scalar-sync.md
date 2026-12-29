# Keep Allegrex SYNC in compiled Wasm regions

## Problem

The European Spider-Man 3 combat replay repeatedly fell back to the interpreter at a scalar `SYNC` instruction. Two matching traces each interpreted 378 instances of `SYNC` in 126 vblanks. The hottest address accounted for 372 entries without a Wasm block in each trace. Other apparent misses typically had a compiled or pending block. The same traces found frequent VFPU conversion transfers, which are separate from uncovered instructions.

## Change

Emit `SYNC` as a cycle-counted instruction within the current Wasm block, including in branch delay slots. The existing memory bus orders CPU accesses, as it does for the interpreter and JavaScript recompiler's `SYNC` implementations. PPSSPP's recompilers likewise handle the instruction without emitting guest work. [PPSSPP instruction table](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/MIPS/MIPSTables.cpp#L199-L201)

## Verification

- The new regression failed because Wasm could run only the initial instruction before reaching `SYNC`. It now requires five cycles for the complete block and checks the result, return PC and exact clock charge. The existing mixed-dispatch test still exercises a genuine unsupported instruction and verifies zero JavaScript regions.
- The production web build, 1,256 unit tests and 12 serving tests passed. Six PSP hardware fixtures for delay slots, memory, cache operations, interrupt control and GE context passed on Wasm and the interpreter.
- All 12 Chrome replays at 4× and xBRZ had 126 timed presentations, 378 enqueues and zero compiled JavaScript regions. Eleven had the same final canvas fingerprint. The differing window was an instrumented control. The hottest Wasm miss disappeared and the two candidate traces each interpreted six `SYNC` instructions, down from 378. Timings overlapped across builds and no sampled vblank interval exceeded 33.4 ms.

## Execution metadata

- Date: 2026-12-29
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
