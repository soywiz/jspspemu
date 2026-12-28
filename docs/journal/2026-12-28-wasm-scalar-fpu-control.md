# Compile scalar FPU control transfers in Wasm regions

## Problem

`CFC1` and `CTC1` stopped Wasm emission. A routine that changes the rounding mode and then reads the condition or exception bits could run partly in the interpreter even after its region had compiled.

## Change

Emit both instructions as transfers within the Wasm region. `CFC1` reads the condition and exception bits produced by preceding Wasm operations. `CTC1` uses the CPU's existing FCR31 write and immediately refreshes the condition, exception bits and rounding policy used by later Wasm instructions. A write in a jump delay slot affects the destination block. At the end of dispatch, publish the exception bits according to the current rounding policy.

PPSSPP also applies the new rounding mode at the instruction and returns the current condition bit when reading FCR31. Jpcsp handles the same control registers and models a smaller subset of the rounding and flag behavior. The precision and timing in this change follow the existing JSPspEmu CPU implementation and PSP fixtures. [PPSSPP FPU transfers](https://github.com/hrydgard/ppsspp/blob/facf1f401c5fe1cf56c66463352c80ec1f2f7419/Core/MIPS/Interpreter.cpp#L741-L780) · [Jpcsp FPU transfers](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/Allegrex/FpuState.java#L194-L229)

## Verification

- The regression previously failed to enter Wasm at the beginning of the sequence. It now executes the full sequence through a linked delay slot and compares the control words and arithmetic results against the interpreter, with the PSP data cache enabled and disabled.
- The web build, 1,239 unit tests and 12 serving tests passed. Seven PSP fixtures passed on Wasm and the interpreter. They cover control registers, rounding, NaNs, a floating-point branch hazard and delayed branches.
- A local headless loop of 720,000 control transfers and arithmetic instructions produced the same registers in both builds. Across ten warmed samples per mode and build, the nearest-mode median fell from 10.70 to 5.86 ms. The upward-mode median fell from 14.21 to 9.46 ms. The loop excludes compilation, and these results cover this instruction sequence.
- Chrome replayed the MediEvil Crypt and Graveyard checkpoints at 4× with WebGPU and xBRZ. Each replay presented 118 frames with zero generated JavaScript regions and no faults or dialogs. Scene timings overlapped with the preceding build.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
