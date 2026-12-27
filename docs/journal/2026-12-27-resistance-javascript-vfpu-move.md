# Emit raw VFPU moves in the JavaScript dynarec

## Investigation

Booted the European Resistance: Retribution disc (UCES01184) in isolated Chrome, created a profile and reached the first Rotterdam firefight. Saved emulator slot 4 while aiming at the Chimeran soldier below the window. Repeated the same trigger input after each restore. The PSP was clocked at 333 MHz. The baseline reached 22.8 to 24.8 presented FPS at 4× with xBRZ and 23.4 FPS at 1×. Guest speed remained around 38–42 percent at both scales.

A worker trace in a separate replay counted 183,644 unprefixed scalar moves, 150,523 unprefixed triple moves and 75,264 quad moves using a pure swizzle. The hot JavaScript region starts at 0x08cd4738. The first Chrome profile appeared to spend more than three seconds in VMOV. Repeating the profile showed that a similarly long gap could instead be attributed to the Wasm import dispatcher. Capping the weight of an individual sample at 3 ms recovered the distribution across normal samples.

## Change

The JS emitter now writes raw register words and updates the source latch without calling the move helper for an identity prefix or a known source prefix. It resolves swizzles, constants and signs at compilation time. A destination mask suppresses the register write while the source latch still updates. Invalid short selectors produce signed zero and leave the latch intact. The emitter reads all source words before writing any destination, retains the existing fallback for an inherited non-default S or D prefix and saturated destinations, and consumes enabled prefixes including T.

The existing [worker VMOV implementation](./2026-12-23-medievil-vfpu-moves.md) provided the source-latch requirements. The [PSP VFPU fixtures](../../test/pspautotests-enabled.ts) cover the details alongside the register and prefix tests.

## Verification

- The new [dynarec regression](../../test/cpu/cpu_dynarecTest.ts) failed first on three move helper calls. It now matches the interpreter on bit patterns, overlapping operands, destination masking, invalid scalar selection and a prefix inherited at function entry.
- Seven alternating Node 25 runs of 50,000 blocks with 24 moves each took a median 45.42 ms before and 13.11 ms after. The loop included identity moves and moves with a constant-producing source prefix and a masked destination.
- The production build, 675 unit tests, 12 serving tests and all 33 VFPU PSP cases under the interpreter, JavaScript and Wasm passed.
- Matched sets at 4× yielded 16.2, 23.4 and 22.6 FPS for the control and 17.8, 24.8 and 23.6 FPS for the candidate. Each set started with a cold launch and used three restores. The roughly 1 FPS warm difference fits the earlier repeat-to-repeat variation. Resistance stays in the slow group.
- After discounting outlier profile gaps, addition and subtraction, source scratch reads, and multiplication accounted for about 267, 183 and 162 ms respectively. A follow-up trace counted 673,291 unprefixed scalar multiplies and 1,121,713 unprefixed scalar or triple adds and subtracts among helper calls on the CPU worker. These counts point to emitted arithmetic and common broadcast prefixes as the next targets for this checkpoint.

## Execution metadata

- Date 2026-12-27
- Provider OpenAI
- Model Unavailable (not exposed by runtime)
