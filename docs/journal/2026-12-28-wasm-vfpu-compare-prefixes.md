# Compile VFPU comparisons and adjacent prefixes in Wasm

## Problem

In the Logan’s Shadow ship checkpoint, two vector comparisons broadcast the fourth target component using an adjacent VPFXT. Entering the JavaScript VFPU helper for those comparisons accounted for about 380,000 calls across 110 guest vblanks. Unprefixed classifications still accounted for another 14,000 calls.

## Change

Lower the remaining VCMP conditions to Wasm. Constant conditions produce a lane mask, and numeric classifications compare sign-masked f32 words. The zero classification follows the local interpreter's subnormal flush. For a known contiguous prefix sequence, reuse the VFPU lane selector for swizzles, constants, absolute value and negation. VCMP consumes the destination prefix and ignores its write mask. A block that inherits active prefixes still runs the original prefix and comparison helpers.

The compiled path retains the per-lane and aggregate condition bits. Branches see the new comparison immediately, and an adjacent MFVC reads the previous condition. PPSSPP and Jpcsp were consulted for the condition classes and prefix application. The local interpreter and PSP fixtures determine the exact observed timing and subnormal behavior. [PPSSPP comparison](https://github.com/hrydgard/ppsspp/blob/facf1f401c5fe1cf56c66463352c80ec1f2f7419/Core/MIPS/InterpreterVFPU.cpp#L1845) · [Jpcsp comparison](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/Allegrex/VfpuState.java#L1880)

## Verification

- The regression tests cover all four vector widths, constant and classification conditions, zeros, subnormals, infinities, NaNs, out-of-range swizzles and inherited prefixes. The adjacent-prefix regression passed register and timing checks before the change, but still called the JavaScript helper twice. It now confirms that the eligible sequence stays in Wasm.
- A Node loop of 810,000 comparisons per sample reduced the typical warmed execution time from about 60 ms to about 10 ms. Both builds produced the same condition and MFVC values.
- Two alternating 2× replays of European slot 5 in Chrome covered the same 110 guest vblanks and 108 presentations per sample. The controls called the comparison helper 393,305–398,480 times. The final variant made zero calls and compiled zero JavaScript regions. Cold time was 2.611–2.618 s versus 2.617–2.654 s, with overlapping peak vblank intervals. Warm time was 1.846–1.869 s versus 1.858–1.903 s. The controls also produced different final captures. These results establish the eliminated calls and do not establish a repeatable overall frame-rate gain.
- At 4×, the same replay made zero to two comparison calls, versus 393,072–399,304. The final build presented 33.1–33.8 FPS warm and 33.8 FPS in turbo, versus 31.8–33.8 FPS warm and 33.0–33.2 FPS in turbo. Cold runs took 3.913–4.057 s versus 3.881–4.084 s, with both builds presenting 108 frames each time.
- The native classification trial alone still made around 380,000 calls. Profiling by instruction address identified the consecutive VPFXT and VCMP pairs, which led to folding the prefixes.
- The web build, 1,230 unit tests, 12 serving tests and all 33 PSP VFPU fixtures passed. The VFPU fixtures ran on both Wasm and the interpreter. The game remains in `5. slow`, with a [separate 4× depth readback bottleneck](2026-12-28-logan-depth-wait-profile.md).
- The full Wasm run on the committed revision `6cdab00c` passed 1,233 unit tests, 12 serving tests, and 814 of 816 PSP cases. `threads/scheduling/callcosts` missed the expected low-priority thread share during mono ATRAC decode. `threads/scheduling/scheduling` produced a different VBlank ordering. Both passed on a separate run of the same bundle, so their results remain sensitive to run conditions.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
