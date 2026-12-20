# Group four independent homogeneous dot products in linked blocks

## Problem

The vertex loop in Up repeatedly computes four VHDP.Q instructions against consecutive matrix columns. The JavaScript worker enters linked WebAssembly blocks here. Grouping dots only in generated JavaScript left the hot transfers in place.

## Change

Recognize four consecutive rows with the same vector, aligned matrix and independent destination in a linked block. Charge all four instructions and keep individual branch delay slots intact. Use the existing fast matrix product with a three-component input and a final one. This follows the homogeneous lane in [PPSSPP Int_VHdp](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/Core/MIPS/InterpreterVFPU.cpp#L1223) and [Jpcsp doVHDP](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/Allegrex/VfpuState.java#L1591).

A separate unrolled implementation also worked. Reusing the matrix operation keeps one arithmetic implementation. Fall back before any writes if there is a prefix or any dot cancels to zero, underflows or produces a non-finite value. Aliases use separate instructions at compile time.

## Verification

The new regression originally saw all 16 scalar calls. It now sees 12 and compares every VFPU register and prefix against ordinary execution, including a masked first result, an overlapping vector and a cancellation in the last row. The block refuses an insufficient clock budget. Build, server checks, 327 unit tests and 41 PSP FPU and VFPU cases passed on each of JavaScript, the interpreter and WebAssembly.

From isolated slot 5 at 2× with no controls, guest seconds 274–283 went from 51.74 to 52.88 FPS. Seconds 284–293 went from 54.11 to 55.86 FPS. In a separate capture run presentations 3, 10, 32, 55 and 155 were pixel-identical to the [earlier tutorial baseline](2026-12-20-up-linked-colors.md). Benefits depend on the exact register layout. This scene still falls short of 60 FPS.

## Execution metadata

- Date: 2026-12-20
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
