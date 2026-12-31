# Keep scalar comparisons and their following no-op together in Wasm

## Problem

In the Armored Core 3 Portable evaluation, two hot `c.lt.s` instructions landed at the end of 128-word regions. The following no-op lay beyond the region boundary. The compiler published a pending COP1 hazard and returned to the host. The interpreter consumed the no-op before the next compiled `bc1tl`. The same sequence accounted for most warm interpreter entries in that scene.

The PSP fixture confirms that a branch immediately after a comparison reads the previous condition bit. The separate branch fixture covers the sequence with an intervening no-op, where the branch reads the new bit. PPSSPP and Jpcsp both clarify likely-branch annulment. The observed condition timing here follows the PSP captures. [PSP hazard fixture](../../data/pspautotests-disabled/tests/cpu/fpu/fpu_branch_hazard.expected) [PPSSPP interpreter at ad1b50c](https://github.com/hrydgard/ppsspp/blob/ad1b50cf6af7881dfd97d56212a1c3df37534ad7/Core/MIPS/Interpreter.cpp#L325-L333) [Jpcsp interpreter at 00ac4d6](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/Allegrex/FpuState.java#L247-L263)

## Change

Allow one more word in a Wasm region when it is a no-op immediately after a scalar compare outside a delay slot. Emit the pair together, accounting for both cycles and preserving instruction-cache observations across the pair. Include the extra word when checking instruction-cache invalidation and validating saved profiles. Older profiles can reuse an observed no-op from an overlapping region after validation against the restored guest RAM.

The initial scanner change passed demand-compilation tests. In the actual game, restored profiles still installed the old 128-word extents, so the two hot handoffs persisted. The second change applied the same lookahead to those profiles using saved instruction words.

## Verification

- The boundary regression failed on the previous build. It now covers local and worker compilation, both condition values, branch-likely annulment, total guest cycles and invalidation from the following cache line. Replacing the no-op with a branch restores the old-condition behavior. A second regression checks overlapping resume regions, including rejection when their recorded no-op differs from restored memory.
- At 4× with xBRZ in headless WebKit, replayed the same 140 vblanks from the evaluation checkpoint and used the same input. Before the fix, warm repeats interpreted 22,817 and 22,856 guest instructions. After the fix, they interpreted 928 and 939, with no samples at the two hot no-ops. Both builds presented 69 frames per warm run at about 29.5 FPS. Peak warm vblank intervals were 19.18–19.54 ms before and 19.40–19.92 ms after. No build generated JavaScript regions or reported Wasm compilation failures. First-restore peaks varied between trials. The 117.44 ms peak on the revised build leaves cold-start mitigation open.
- In separate 360-vblank turbo replays at the same resolution, warm Wasm presented 97.25–101.27 FPS and JavaScript presented 94.86–101.58 FPS. The first restore presented 92.00 FPS on Wasm and 67.24 FPS on JavaScript, with peak intervals of 109.14 ms and 633.28 ms. Each backend had one fresh launch. The Wasm launch used its saved compiler profile.
- The build, 1,807 unit tests and 15 local server tests passed. Six PSP fixtures passed in Wasm and the interpreter. The first targeted integration command used an incomplete instruction-cache fixture path. The corrected command passed the branch, hazard, NaN, rounding, branch-delay and instruction-cache cases.

## Execution metadata

- Date `2026-12-31`
- Provider OpenAI
- Model `Unavailable (not exposed by runtime)`
