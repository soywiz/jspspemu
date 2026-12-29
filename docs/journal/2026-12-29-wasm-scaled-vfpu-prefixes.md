# Fold VFPU prefixes into scaled conversions in Wasm

## Problem

In the Spider-Man 3 combat replay, `VF2IN.Q` repeatedly used a source swizzle. The compiler recognized the conversion but did not fold its source prefix. The trace counted about 38,500 `VF2IN` helper calls and 54,800 source-prefix transfers per 126 vblanks. [Warm dispatch census](2026-12-29-wasm-scalar-sync.md)

## Change

Extend the existing prefix folding to all four float-to-integer rounding modes and integer-to-float conversion. Compile the source swizzle and modifiers into the lane reads, apply the destination lane mask, and apply floating-point saturation only for integer-to-float results. Float-to-integer results retain the PSP denormal flush, NaN and signed limit behavior. The same register operations work in shared and headless Wasm. Inherited prefixes still use the existing helper when their values are unknown to the compiler. [PSP scaled conversion fixture](../../data/pspautotests-disabled/tests/cpu/vfpu/convert_scaled.c)

## Verification

- The new regression checks aliased inputs and outputs, swizzles outside the source width, destination masks, saturation and inherited prefixes with both memory layouts. It compares all result and prefix state against the interpreter. The previous emitter called the host helper for a conversion whose prefixes were known at compile time in each memory layout.
- The production build, 1,258 unit tests and 12 serving tests passed. Seven PSP hardware fixtures passed with both Wasm and the interpreter. The final saturation and masking cases also passed in the focused Wasm unit suite.
- On the local Node benchmark, five warmed samples of 500,000 guest loop iterations yielded medians of 37.03 to 3.64 ms for swizzled `VF2IN.Q`, 49.93 to 3.43 ms for prefixed and masked `VF2IU.Q`, and 3.31 to 3.37 ms for unprefixed `VF2IN.Q`. Register bits matched for every case.
- All 12 first-round Chrome replays at 4× and xBRZ had the same final image, 126 timed presentations, 378 enqueues and zero compiled JS regions. `VF2IN` helper calls went from 38,528 to zero in both instrumented candidate replays. Source-prefix transfers fell from about 54,800 to 16,270. The candidate was slower in the initial warm windows. In a repeat with reversed and alternating order, 17 of 18 endpoints matched the reference image. The differing endpoint came from the control. Matched warm times ranged from 2.48–2.55 s on the control and 2.45–2.59 s on the candidate. No sampled vblank interval exceeded 33.4 ms in either round.

## Execution metadata

- Date: 2026-12-29
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
