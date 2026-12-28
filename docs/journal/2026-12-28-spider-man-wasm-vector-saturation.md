# Keep saturated vector arithmetic in linked Wasm blocks

## Investigation

In the Spider-Man 3 combat replay at 4×, the worker called the JavaScript vector helper about 2.09 million times over vblanks 8818–8944. The trace counted 366,016 `VSCL` calls with an active destination prefix. In 363,369 of those calls, the prefix clamped the first three lanes to [-1, 1] and masked the fourth. The remaining calls used the same clamp on all lanes.

## Change

The worker emitter applies known destination saturation for vector add, subtract, multiply and scale. The generated code selects among the original result and the two limits after rounding. It preserves NaN bits, signed zero in the [-1, 1] range, and masked destinations. It also recognizes that `VRSQ` consumes all inherited prefixes. Sequences with unknown active prefixes still use the existing helper.

Both PPSSPP and Jpcsp decode saturation independently for each lane. The worker preserves jspspemu's results and uses the same range definitions. [PPSSPP destination prefix](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/MIPS/InterpreterVFPU.cpp#L172-L187) · [Jpcsp destination prefix](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/Allegrex/VfpuState.java#L569-L577)

## Verification

- The new regression first failed because saturated scales still called JavaScript. It now matches the register bits, prefix state and return PC of the JS implementation for aliased scales, a preserved lane, both saturation modes, negative zero, infinities and a NaN.
- The first six-launch comparison in Chromium moved the warm median from 2,662 to 2,650 ms and the cold median from 2,907 to 2,939 ms. In a separate comparison, warm medians were 2,680 ms for the baseline, 2,656 ms when clamping before rounding, and 2,592 ms when clamping after rounding. All timed windows recorded 378 enqueues, 156 presentations and identical image captures.
- In the third comparison, the after-rounding path reduced the warm median from 2,658 to 2,618 ms and the cold median from 2,937 to 2,888 ms. These replays also matched the enqueue count, presentation count and capture. A related prototype that emitted the reciprocal-square-root table calculation matched the existing helper on 32,766 positive normal operands in isolation, but changed the final image in all four game replays. Its timings were excluded and the prototype was set aside.
- A new instrumented replay recorded zero calls to the JS helper for `VSCL` and saturating `VPFXD`, alongside 366,020 `VRSQ` imports. The combat replay remains slower than the approximately 2.10 seconds it takes at the original rate.
- The web build, 1,003 unit tests and 12 serving tests passed. All 41 selected PSP FPU and VFPU fixtures passed with each of the JavaScript, interpreter and Wasm backends.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
