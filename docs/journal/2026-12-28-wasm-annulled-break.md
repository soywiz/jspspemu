# Link Wasm through untaken divide guards

## Problem

MediEvil often follows an integer divide with `BEQL` and a `BREAK` in its delay slot. The Wasm emitter stopped the block at such a branch even when the divisor was nonzero and the delay slot was annulled.

## Change

Emit the condition and link the fallthrough for integer likely branches with a `BREAK` delay slot. A taken branch exits to the interpreter at the branch PC with the unspent cycle budget. This keeps the `BREAK` and the delay-slot state under the ordinary PSP exception handling. The integration case covers unusual branch instructions in annulled slots, so the emitter only applies this change to `BREAK`.

PPSSPP’s IR compiler also handles the common likely branch over a divide guard. Jpcsp’s interpreter advances past the annulled slot while keeping the taken target as the next PC. [PPSSPP branch lowering](https://github.com/hrydgard/ppsspp/blob/facf1f401c5fe1cf56c66463352c80ec1f2f7419/Core/MIPS/IR/IRCompBranch.cpp#L104-L151) · [Jpcsp BEQL](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/Allegrex/BcuState.java#L242-L249)

## Verification

The new unit regression failed with the earlier emitter. It checks linked fallthrough, taken exits both at the start of a block and after another instruction, the guest cycle budget and the interpreter’s resume PC after `BREAK`.

The build, 1,123 unit tests and 12 web server checks passed. The PSP delay-slot, branch, divide and unaligned-jump fixtures passed in Wasm mode. The delay-slot and divide fixtures also passed in interpreter mode.

In two alternating pairs of the same 455-vblank Dan’s Crypt replay at 4×, the baseline took 8.251–8.263 s cold and 7.787–7.799 s warm. With the new branch emission it took 8.236–8.241 s cold and 7.775–7.783 s warm. Each warm run presented 455 frames. The difference is small and the slowest warm windows still ran at roughly 54 FPS.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
