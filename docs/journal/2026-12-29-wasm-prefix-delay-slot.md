# Fold VFPU prefixes into Wasm branch delay slots

## Problem

In the Spider-Man 3 combat replay, a target prefix at `0x08934098` supplies absolute values to `VDOT.P` in the delay slot of a direct jump. The emitter looked for a consumer immediately after the prefix. Each of the two matching traces therefore recorded 16,632 helper calls for the prefix and another 16,632 for the dot product.

## Change

Look through a branch with an unconditional delay slot and apply the existing prefix folding to the instruction in that slot. Let the usual branch emitter compute the branch condition or target and account for the delay slot. If a prefix is already active at entry, replay the writes and the VFPU instruction through the existing helper. Branch-likely instructions retain the original behavior so an annulled slot leaves its prefix active.

## Verification

- The regression covers a direct jump, both outcomes of a conditional branch, both outcomes of a branch-likely instruction, and entry with an inherited source prefix. The control stopped after the prefix because the nominal block limit splits before the branch. With the new emitter, the first two cases can run as one 66-instruction block and produce the same PC and VFPU state as the interpreter.
- The production build, 1,261 unit tests and 12 serving tests passed. Nine PSP hardware fixtures covering scalar and VFPU branches, delay slots, prefix consumption and vector arithmetic passed with both Wasm and the interpreter.
- The candidate's two instrumented Chrome replays made no `VPFXT` or `VDOT` transfers. The two control traces made about 16,600 of each. Across the two browser comparisons, 26 of 30 windows matched the reference canvas and 378 GE enqueues. Three differing windows ran on the control and one on the candidate. All windows recorded zero JavaScript dynarec regions.
- The alternating-order repeat took 2.60–2.67 s cold on the control and 2.64–2.69 s cold on the candidate. The second matching warm loads took 2.47–2.51 s and 2.46–2.48 s, respectively. All sampled intervals stayed below 30 ms, including one slower first warm load on the candidate. These measurements confirm fewer Wasm-to-JavaScript calls in the replay. A frame-rate gain and behavior in other games remain unverified.

## Execution metadata

- Date: 2026-12-29
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
