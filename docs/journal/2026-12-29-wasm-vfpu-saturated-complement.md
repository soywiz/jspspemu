# Compile VFPU saturated complement in Wasm

## Problem and change

`VSOCP` left compiled code or prevented compilation of a return that used it in the delay slot. Its lowering expands S and T with the instruction's forced prefix fields, adds and clamps each result to the hardware's unsigned saturation range, and emits the output mask. The source operands are all read before writing overlapping destinations. Literal prefixes can be folded, and inherited prefixes use the existing allocation-free helper from the compiled block.

[PPSSPP's VSOCP handler](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/MIPS/InterpreterVFPU.cpp#L742-L775) describes the source expansion and forced clamp. [Jpcsp's implementation](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/Allegrex/VfpuState.java#L2540) records the paired result. The PSP hardware fixtures exercise prefix consumption and overlapping lanes.

## Verification

- Both regression tests failed to enter the compiled region before the fix. In shared and headless Wasm the encoded sizes now agree with interpreter state for overlapping outputs, masks, literal and inherited prefixes, signed zeros and subnormals, infinities, and signed NaNs.
- The production build passed. The unit suite passed 1,279 tests and the serving suite passed 12. Five PSP hardware fixtures passed with both Wasm and the interpreter: `prefix_consume`, `overlap`, `vector`, `signed_zero`, and `specials`.
- Six Node samples of 800,000 pair instructions gave a median of 77.37 ms on the control and 3.41 ms with native Wasm. The output words matched. The control interpreted 1,100,000 instructions per loop including control flow. The compiled loops interpreted zero.

## Execution metadata

- Date: 2026-12-29
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
