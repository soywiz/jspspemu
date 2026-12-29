# Keep VFPU cross products and determinants in Wasm

## Problem and change

`VCRS.T`, the single and pair `VCRSP` encodings, and `VDET` stopped the compiled block. They now compile, including as branch delay-slot instructions.

`VCRS.T` uses the GE-independent VFPU multiply rules, including denormal inputs, and reads all operands before writing overlapping destinations. The single `VCRSP` encoding writes zero. In shared fast mode, the pair encoding evaluates its single prefixed product, applies the first destination prefix to the last output lane, and clears the first lane. `VDET` uses the existing fast dot-product path with the determinant's target swizzle and negated second term. Exceptional results, inherited prefixes, and exact dot accumulation in headless mode still use the existing allocation-free helpers within the Wasm block.

[PPSSPP's cross and determinant handlers](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/MIPS/InterpreterVFPU.cpp#L1418) and [cross-product encodings](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/MIPS/InterpreterVFPU.cpp#L2141) describe the prefix rewrites and evaluation order. [Jpcsp's handlers](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/Allegrex/VfpuState.java#L1608) implement the regular cross products and determinant. The PSP hardware fixtures cover the additional encodings and exceptional values.

## Verification

- Both regression cases could not enter the compiled region before the fix. They now match interpreter state for shared fast mode and headless exact mode, with register overlap, pending prefixes, masked lanes, signed zero, subnormals, infinities, and NaNs.
- The production build passed. The unit suite passed 1,275 tests and all 12 serving tests passed. Six PSP hardware fixtures passed with both Wasm and the interpreter: `prefix_lanes`, `nan_gen`, `fcr31`, `overlap`, `undefined`, and `signed_zero`.
- Six Node samples of 800,000 operations each produced the same output words. Warm median times fell from 62.19 to 2.67 ms for `VCRS.T`, from 60.71 to 1.70 ms for `VDET.P`, and from 55.44 to 1.26 ms for `VCRSP.P`. The control interpreted 1,100,000 instructions per loop including surrounding control flow. The compiled loops interpreted zero. These timings isolate the instructions in shared fast mode.

## Execution metadata

- Date: 2026-12-29
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
