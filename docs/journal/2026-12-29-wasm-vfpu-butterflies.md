# Compile VFPU butterfly instructions in Wasm

## Change

The Wasm block emitter stopped before VBFY1 or VBFY2, so the guest ran those instructions through the interpreter. It now emits pair and quad VBFY1 and quad VBFY2. The quad path shuffles and adds the four lanes with WebAssembly SIMD when available. The scalar path uses the existing VFPU denormal and result rules. Both read the inputs before writing any overlapping destination. Active prefixes and nonstandard sizes use the existing butterfly helper inside the compiled block.

PPSSPP describes the two instructions as a forced lane swizzle and alternating sign change. Jpcsp implements the adjacent pair and two-half sums and differences for their supported sizes. The PSP hardware captures cover overlapping registers, signed zero, NaN and infinity. [PPSSPP VBFY implementation](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/MIPS/InterpreterVFPU.cpp#L1261) · [Jpcsp VBFY implementation](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/Allegrex/VfpuState.java#L2490)

## Verification

- Both new regressions first failed because the emitter could not compile a return with VBFY in its delay slot. They now pass with SIMD forced off and on. They compare the register bits, prefix state and return PC against the interpreter for aliased registers, prefixes, denormal inputs, cancellation, infinities and NaNs.
- In a warmed Node guest loop of 500,000 instructions, the previous interpreter boundary took 278–280 ms at the median across the three forms. Scalar Wasm ran the same loops in 2.3–3.1 ms, and the quad SIMD cases took 2.9–3.0 ms. Every build produced the same register bits. These numbers include the guest loop and dispatch work.
- The combined web build passed, along with 1,251 unit tests, 12 serving tests and nine PSP cases in both Wasm and the interpreter. The VFPU cases covered overlapping registers, ordinary vector operations, special values and prefixes. No game frame-rate improvement is claimed for this instruction change.

## Execution metadata

- Date: 2026-12-29
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
