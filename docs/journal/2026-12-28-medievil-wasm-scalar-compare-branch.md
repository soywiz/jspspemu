# Keep scalar comparisons before integer branches in Wasm

## Problem

The warm Dan's Crypt replay still entered the interpreter at scalar `c.lt.s` instructions. The probe counted 281 entries at three PCs over 120 vblanks. Disassembly found an integer `bne` at two of the PCs and a direct `j` at the third. The Wasm emitter excluded the comparison whenever the next instruction had a delay slot, even though only an immediately following COP1 branch can observe the old condition bit.

## Change

Emit the scalar comparison before integer and direct control-flow branches. Keep the existing fallback for an adjacent COP1 branch, a comparison in a delay slot, and boundaries that can exit through a syscall, break or exception return.

## Verification

- The new unit regression fails on the previous emitter and passes with the fix. It executes the compare and integer branch in Wasm for both integer outcomes, checks the delay slot and FPU condition bit, and includes ordered comparisons and NaN. A later COP1 branch uses the updated condition.
- In the instrumented 120-vblank replay, the 281 entries at uncompiled comparisons dropped to zero. The game presented 120 frames with either worker, and both recorded zero generated JavaScript regions. The sampled warm replay took 2.11 seconds before and 2.01 seconds after. Cold generation pauses remain.
- In the alternating 180-vblank replay, the warm samples took 3.01–3.11 seconds before and 3.00 seconds after at 4×. The first cold vblank still took about 200 ms. The title remains in the slow tier pending broader scene coverage and lower cold latency.
- In turbo, the cold samples took 2.90–2.97 seconds before and 2.87–2.88 seconds after. Warm timings overlapped at 2.26–2.32 seconds before and 2.30–2.32 seconds after.
- The production build, 1,141 unit checks and 12 isolated-server checks passed. The PSP FPU branch, branch hazard, NaN and control register fixtures passed with both Wasm and the interpreter.

## Execution metadata

- Date 2026-12-28
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
