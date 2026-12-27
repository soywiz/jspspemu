# Fold arithmetic prefixes into linked WebAssembly blocks

## Investigation

The [Rotterdam replay](./2026-12-27-resistance-vfpu-register-reads.md) still crossed from WebAssembly to JavaScript for many vector adds, subtracts and multiplies. A worker trace found repeated VADD and VSUB with literal ones, VSUB with simultaneous source, target and destination prefixes, and VSCL with a modified source and a destination mask. The existing fold was limited to two consecutive prefix instructions and rejected arithmetic modifiers and nonzero constants.

## Change

The linked block compiler can fold up to three consecutive prefixes before VADD, VSUB, VMUL or VSCL. It emits source swizzles, absolute values, negation, numeric constants and destination write masks directly. VSCL resolves its scalar broadcast before applying target modifiers. The code reads operands before writing overlapping destinations and keeps the sign of multiply NaNs. Inherited prefixes and destination saturation still use the existing helpers. The block's instruction budget includes the folded prefix instructions.

## Verification

- The new worker-block regression fails on the previous emitter because it calls JavaScript for four extra arithmetic instructions. It also checks the register results, an inherited write mask, a masked aliased multiply, invalid short selectors, scalar broadcast, NaN bits and instruction counts.
- The production build and `npm test -- --wasm` with all 33 VFPU fixtures passed. This includes 678 unit and 12 serving tests. Existing regressions still exercise prefix and branch hazards, and extra dot-product terms keep their previous path.
- Replayed Resistance: Retribution slot 4 in isolated Chrome at 4× with xBRZ textures and presentation effects off. The baseline and candidate used identical trigger input in two sets of five-second windows, with build order reversed for the second set.

| Build | First run after launch, FPS | Warm runs, FPS | Warm mean guest speed |
| --- | --- | --- | --- |
| Previous | 20.1, 19.1 | 25.3, 27.1, 26.4, 25.6 | 43.9% |
| Folded prefixes | 21.7, 20.2 | 28.2, 29.1, 27.6, 28.6 | 47.6% |

Warm mean FPS increased from 26.1 to 28.4 in this scene. The game still falls short of its original speed and stays in the slow group.

## Execution metadata

- Date: 2026-12-27
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
