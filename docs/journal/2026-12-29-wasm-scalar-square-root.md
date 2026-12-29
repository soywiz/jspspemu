# Compute nearest-mode scalar square roots inside Wasm

## Problem

The Driver 76 Wasm trace called the JavaScript scalar FPU helper about 58,450 times for `SQRT.S` during the 240-vblank driving window.

## Change

For nonnegative inputs in nearest rounding mode, compute the root and round to float32 inside Wasm. Squaring that float32 value in float64 gives an exact product for the inexact flag. The path preserves negative zero, handles positive infinity, and leaves directed rounding and invalid operations with the existing FPU helper. PPSSPP uses a host square root and models the PSP's positive NaN for negative input. Jpcsp converts the host double square root to float32. [PPSSPP scalar interpreter](https://github.com/hrydgard/ppsspp/blob/facf1f401c5fe1cf56c66463352c80ec1f2f7419/Core/MIPS/Interpreter.cpp#L1189) · [Jpcsp scalar FPU](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/Allegrex/FpuState.java#L285)

## Verification

- The new Wasm regression first failed on a helper call for nearest-mode zero. It checks result bits and FCR31 through a branch delay slot for both zeros, denormals, normal and maximum finite values, infinity, a negative number, and two NaNs. It covers all rounding modes and seeded sticky and cause bits. All 159 Wasm unit cases passed.
- A linked Node test ran 800,000 square roots, preserving the result bits, FCR31 and final loop counter. Control medians were 7.78–7.90 ms and revised medians were 2.77–2.87 ms. First compilation was about 4–5 ms in both versions.
- The Driver 76 replay on muted headless Chrome kept 239 presentations over 240 measured vblanks. The warm control called the square-root helper 58,456 times. The revised build made zero calls and generated zero JavaScript regions. Warm wall time was about 3.9 s in both builds while the full integration suite ran separately.
- The PSP scalar FPU, control register, denormal, NaN and rounding-mode fixtures passed on Wasm and the interpreter.

## Execution metadata

- Date `2026-12-29`
- Provider OpenAI
- Model `Unavailable (not exposed by runtime)`
