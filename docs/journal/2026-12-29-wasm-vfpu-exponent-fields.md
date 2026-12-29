# Compile VFPU exponent-field operations in Wasm

## Problem and change

`VSBZ`, `VLGB`, `VSBN` and `VWBN` stopped the compiled block, including when placed in a return delay slot. The emitter now uses Wasm integer operations for the exponent and significand fields and converts the signed base-2 exponent to float for `VLGB`. It retains the existing behavior for zeros, subnormals, infinities and NaNs, and applies the source and destination prefixes before writing any overlapping registers. Known prefixes are emitted with the operation. Inherited prefixes use the existing helper inside the compiled block.

[PPSSPP's VFPU interpreter](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/MIPS/InterpreterVFPU.cpp#L2224-L2346) documents the field operations and exceptional inputs. Jpcsp implements [exponent replacement](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/Allegrex/VfpuState.java#L1509) and [wide exponent replacement](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/Allegrex/VfpuState.java#L3041).

## Verification

- Both regression cases failed to enter the Wasm block on the previous build. They now pass in shared and headless modes, with scalar and vector encodings, boundary immediates, undefined swizzles, overlapping registers, and raw signed zero and NaN bits.
- The production build passed. The unit suite passed 1,277 tests and all 12 serving tests passed. The PSP hardware fixtures `vector`, `prefix_consume`, `prefix_ctrl`, `undefined`, `specials` and `overlap` passed with both Wasm and the interpreter.
- Six warm Node samples of 800,000 operations each produced identical output bits. Median times fell from 39.82 to 1.54 ms for `VSBZ.Q`, from 38.53 to 1.10 ms for `VLGB.P`, from 47.65 to 1.25 ms for `VSBN.T`, and from 43.64 to 1.60 ms for `VWBN.Q`. The control interpreted 1,100,000 instructions per loop including control flow. The compiled loops interpreted zero. The test isolates these instructions and does not measure game throughput.

## Execution metadata

- Date: 2026-12-29
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
