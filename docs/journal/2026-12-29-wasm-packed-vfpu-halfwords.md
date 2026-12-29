# Pack signed and unsigned VFPU halfwords in Wasm

## Problem

After the scaled conversion change, a matching Spider-Man 3 combat replay still made 38,528 `VI2S` transfers to the VFPU helper in 126 vblanks. The code used quad sources and did not have active prefixes at those transfers. [Scaled conversion measurements](2026-12-29-wasm-scaled-vfpu-prefixes.md)

## Change

Emit `VI2S` and `VI2US` directly for all four encoded source widths in shared and headless Wasm. Select the high halfword for signed packing and clamp negative inputs before unsigned packing. An unpaired lane supplies the low halfword. The emitter computes every packed value before writing to registers, including when a destination overlaps its source. Inherited prefixes still use the existing helper. [PSP conversion fixture](../../data/pspautotests-disabled/tests/cpu/vfpu/convert.c)

## Verification

- Both new regressions failed on the previous emitter's host-call count. They now pass in shared and headless Wasm for all widths, signed and unsigned inputs, overlapping registers, inherited prefixes and a branch delay slot. Results, source latches and control registers match the interpreter.
- The production build, 1,260 unit tests and 12 serving tests passed. Six PSP hardware fixtures passed with both Wasm and the interpreter.
- Node loop medians over five warm samples of 500,000 guest iterations fell from 20.05 to 1.92 ms for `VI2S.Q` and from 19.37 to 2.07 ms for `VI2US.Q`. Packed register bits matched.
- In the traced Chrome combat replay, the 38,528 `VI2S` helper calls fell to zero. The first untraced comparison showed slower warm times, so it was repeated using alternating order and a second warm load. In that repeat, matching warm runs took 2.47–2.54 s on the control and 2.47–2.56 s on the candidate. Cold runs took 2.57–2.66 s and 2.65–2.67 s, respectively, and the longest frame was under 29 ms on both. Across the two comparisons, 28 of 30 windows matched the reference frame and 378 GE enqueues. The other two were both on the control. Every window reported zero JavaScript dynarec regions.
- This removes the measured helper overhead but does not establish a sustained frame-rate improvement in Spider-Man 3. Other scenes and browsers may exercise different prefix and packing patterns.

## Execution metadata

- Date: 2026-12-29
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
