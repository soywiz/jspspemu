# Keep COP1 comparisons and adjacent branches in Wasm

## Problem and change

Six scalar compare opcodes and every compare immediately before a COP1 branch or in a delay slot could stop a Wasm region. The emitter now handles all sixteen scalar compare encodings. For a known adjacent COP1 branch, it captures the previous condition first, then writes the new condition before emitting the branch's delay slot. A comparison in an unrelated branch's delay slot or at an uncertain boundary uses the existing CPU comparison with its guest PC and returns to the dispatcher so the one-instruction hazard can be honored at the destination.

[PPSSPP's COP1 comparisons](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/MIPS/Interpreter.cpp#L1224-L1276) and [Jpcsp's condition handling](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/Allegrex/FpuState.java#L338) confirm the unordered, equal and less-than condition selection. The repository's [PSP branch hazard fixture](../../data/pspautotests-disabled/tests/cpu/fpu/fpu_branch_hazard.expected) distinguishes the branch's old bit from the new FCR31 bit.

## Verification

- Both regressions failed to execute the comparison region before the fix. They now pass for all sixteen encodings and all four branch variants, including annulled delay slots, NaNs, signed zero, and a branch whose destination is another COP1 branch.
- The production build passed. The unit suite passed 1,273 tests and the serving suite passed 12. Six PSP hardware fixtures passed with Wasm and the interpreter, including FPU branches, branch hazards, NaNs, FCR and general delay slots.
- A representative-word audit of the 258 entries in the instruction table gave 233 compiled ordinary entries, up from 227. A compare in a return delay slot now compiled for all sixteen encodings. This audit tests emission with one representative word for each entry.
- Six warmed Node samples of a 300,000-iteration compare and likely-branch loop gave a median of 167.07 ms for the old path and 1.34 ms for the new path. Both produced exactly 299,999 taken delay slots. The control interpreted 899,999 instructions in each timed run, and the new path interpreted zero.
- In Chromium at 4× with xBRZ, each restore replay of Dan's Crypt and the Graveyard presented 118 images across 120 guest vblanks with zero generated JavaScript regions and no runtime dialogs. Warm windows were 2.039–2.052 s in the Crypt controls and 2.042–2.060 s with the fix, and 1.985–1.986 s versus 1.986–1.987 s in the Graveyard. All Graveyard captures matched. Some Crypt final captures varied across reloads. A repeat captured after the renderer settled, with an identical cold pair and only 10 differing pixels in the closest pair for the other candidate cold run. A pair of warm controls differed by 200,261 pixels, so the final capture alone cannot establish replay determinism in the Crypt.
- The largest cold Graveyard interval was 223 ms in one candidate run and 102 ms in the other, versus 95 ms in each control. Cold Crypt controls peaked at 47–112 ms and candidate runs at 47–48 ms. The two checkpoints still show cold-start variation. The browser test did not establish a repeatable scene-level speedup or verify the rest of the game.

## Execution metadata

- Date: 2026-12-29
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
