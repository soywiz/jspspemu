# Compile VFPU signum with scalar and SIMD Wasm

## Problem and change

`VSGN` stopped Wasm blocks at the instruction and prevented compilation of a return that used it in the delay slot. It now lowers to scalar bit operations or a four-lane SIMD expression when the result can be written with one vector store. The scalar path also folds known S, T and D prefixes. It handles the forced T constants, the original NaN sign, zero and denormal inputs, invalid source swizzles, and a masked or saturated destination. It reads all selected inputs before writing any overlapping destination. Inherited prefixes use the existing allocation-free helper inside the compiled block.

[PPSSPP's VFPU interpreter](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/MIPS/InterpreterVFPU.cpp#L777-L810) describes the extended T constants and signed NaN behavior. [Jpcsp's implementation](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/Allegrex/VfpuState.java#L2619) uses the host signum operation. The PSP special-values and prefix fixtures cover behavior beyond that operation.

## Verification

- Both regression cases could not execute the compiled branch before the change. They now match the interpreter with and without SIMD. The cases cover all four vector sizes, overlapping outputs, known and inherited prefixes, NaNs, signed zeros, and positive and negative subnormals.
- The web build passed. The unit suite passed 1,269 tests and the serving suite passed 12. Five PSP fixtures passed with both explicit Wasm and the interpreter. They cover specials, vectors, prefix consumption, control prefixes, and register overlap.
- In a warmed Node loop of 1.2 million quad signum operations, the previous column layout took about 105 ms with interpreter fallback. The emitted scalar code took about 2.3 ms and retired the whole loop in Wasm with the same four output words. SIMD stores to individual lanes took about 2.8 ms on that layout. For contiguous input and output rows, the final SIMD route took about 1.4 ms against 2.2 ms for scalar. These are isolated instruction timings.

## Execution metadata

- Date: 2026-12-29
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
