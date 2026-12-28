# Compile fixed scalar rounding instructions in Wasm regions

## Problem

`ROUND.W.S`, `CEIL.W.S` and `FLOOR.W.S` stopped Wasm emission. `TRUNC.W.S` already used the scalar conversion helper, and `CVT.W.S` used the current FCR31 rounding mode.

## Change

Emit a fixed-rounding transfer for all four neighboring opcodes. The low two bits select the mode passed to the existing CPU helper. This preserves saturation, inexact and invalid flags, and overlapping source and destination registers. PPSSPP likewise gives the four opcodes fixed modes, including ties-to-even for `ROUND.W.S`. [PPSSPP scalar conversion](https://github.com/hrydgard/ppsspp/blob/facf1f401c5fe1cf56c66463352c80ec1f2f7419/Core/MIPS/Interpreter.cpp#L1204-L1209) · [Jpcsp scalar conversion](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/Allegrex/FpuState.java#L301-L315)

## Verification

- The regression previously failed to enter Wasm for `ROUND.W.S`. It now compares the result and FCR31 against the interpreter for all four opcodes and three control values. Cases include positive and negative ties, signed zeros, infinities, NaNs, and signed integer boundaries.
- The web build, 1,240 unit tests and 12 serving tests passed. Six PSP fixtures passed in Wasm and the interpreter. They cover scalar arithmetic, FCR31, rounding, denormals and NaNs.
- A local headless loop of 720,000 fixed-mode conversions matched register outputs. Warmed medians across ten samples dropped from 11.28 to 6.28 ms for positive half ties and from 11.41 to 6.24 ms for negative half ties. These comparisons cover the mixed conversion loop after compilation.

## Execution metadata

- Date: 2026-12-29
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
