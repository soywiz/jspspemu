# Recheck Wasm dispatch after invalidating a guest instruction line

## Problem

A compiled guest `CACHE` instruction could remove the active block's table entries, then execute old code through the rest of the block or an intra-module tail link. A Chrome worker reproduced the stale result after rewriting guest code. The same issue occurred when `CACHE` was in a branch delay slot. PSP instruction-cache hit invalidation also removes translated code in the reference implementations. [PPSSPP interpreter](https://github.com/hrydgard/ppsspp/blob/master/Core/MIPS/Interpreter.cpp) · [Jpcsp instruction definitions](https://github.com/jpcsp/jpcsp/blob/master/src/jpcsp/Allegrex/Instructions.java)

## Change

End the current Wasm dispatch after an instruction-cache index or hit invalidation, including in a branch delay slot. Publish the fallthrough or already computed branch destination so the CPU looks up its current compiled entry. Reserve the sequential instruction after `CACHE` as a separate entry so invalidating an unrelated line can resume with compiled code. Data-cache instructions retain their existing handling.

## Verification

- The regression covers a hit invalidation followed by rewritten code, a hit invalidation in the delay slot of a locally linked branch, and an index invalidation of a resident line. The old compiler produced `1,1,1` in a real headless Chrome worker. The new compiler produced `8,8,8`. Tail calls were enabled, and both runs recorded zero JavaScript dynarec compilations and zero Wasm failures.
- The focused Wasm unit suite passed. The full unit suite passed 1,827 checks, the isolated server suite passed 15, and the web build succeeded. The PSP instruction-cache, cache-operation, data-cache and delay-slot branch fixtures passed in Wasm and the interpreter.
- Replayed 140 guest VBlanks in the Type-0 plaza, with split workers and 4× Apple WebGPU in Chrome. Warm controls presented 29.28–29.29 FPS. The two candidate repeats presented 29.28 FPS with maximum intervals of 28.5 and 30.1 ms. The candidate's first replay included a 604 ms gap overlapping GPU queue and pipeline work. This change addresses stale instruction execution. The cold GPU delay remains observable.

## Execution metadata

- Date: 2027-01-01 (CET)
- Provider: OpenAI Codex
- Model: Unavailable (not exposed by runtime)
