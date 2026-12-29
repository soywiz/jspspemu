# Emit VFPU identity vectors and constant prefixes in Wasm

## Problem

Spider-Man 3 invoked the `VIDT` helper about 156,000 times in 126 guest vblanks at the combat checkpoint. `VZERO` and `VONE` already emitted loads of constants when no prefixes were active. An adjacent prefix still sent those operations through the host even when the resulting constants were known at compile time.

## Change

Use the same identity selector in the interpreter and both recompilers. Emit the constant lane bits for `VIDT`, `VZERO` and `VONE` in shared and headless Wasm. Fold adjacent prefixes into those constants, accounting for extension, negation, destination masking and saturation. A block entered with inherited prefixes can still apply the original operations and consume them through the existing helper. PPSSPP also rewrites the source selectors to constants and applies the destination prefix. Jpcsp selects its identity lane with a size modulus. The emitter preserves jspspemu's existing selection for every encoded width. [PPSSPP VFPU interpreter](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/MIPS/InterpreterVFPU.cpp#L434-L502) · [Jpcsp VFPU state](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/Allegrex/VfpuState.java#L2067-L2074)

## Verification

- The new regression compared all register and prefix state against the interpreter for the four identity widths, known constant prefixes, inherited prefixes and a delay slot. Its host-call assertion failed with seven calls on the previous build. The existing masked `VONE` regression still checks all its lane values and now expects zero initializer calls.
- The production build, 1,253 unit tests and 12 serving tests passed. Six PSP hardware fixtures passed in Wasm and the interpreter, including prefix consumption, vector operations and saturation.
- Five warmed Node samples of 500,000 guest loop iterations yielded a median of 9.47 to 1.75 ms for `VIDT.Q` and 64.47 to 2.05 ms for the sequence with source and destination prefixes. The output register bits matched in both comparisons.
- Chrome replayed Spider-Man 3 combat at 4× with xBRZ and turbo across 36 control and candidate windows. Each window had 378 GE enqueues, 126 timed presentations and zero compiled JS regions. All 24 cold and warm replays matched the final canvas fingerprint. Two of 12 instrumented replays had a different final image and different counts in other VFPU instructions. Both were on the candidate. The remaining traced replays matched the baseline image and retained no `VIDT` imports. Cold timings ranged from 2.64–2.84 s on the control and 2.68–2.75 s on the candidate. Warm ranges were 2.52–2.74 s and 2.51–2.62 s respectively. No timed vblank interval exceeded 33.4 ms. The test scene still needs performance work.

## Execution metadata

- Date: 2026-12-29
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
