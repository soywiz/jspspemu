# Keep VFPU control-register moves inside Wasm

## Problem and change

Moving a value between a VFPU register and a control register cut off the compiled region. The same happened when `MTVC` wrote a prefix or another control register from an integer register. These transfers now stay within the region, including in branch delay slots.

`VMFVC` reads the current condition bits from Wasm and returns zero for undefined control indices. Other control reads and writes use the existing CPU state implementation. `VMTVC` reconciles pending Wasm comparisons before updating the condition bits. Control writes to S, T and D prefixes update both the runtime guard and the emitter's knowledge of pending prefixes. Integer `MTVC` to CC still uses the instruction path that tracks delayed visibility to VFPU branches.

The control-field and mask handling were checked against [PPSSPP's VFPU interpreter](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/MIPS/InterpreterVFPU.cpp#L1770-L1829) and [Jpcsp's control moves](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/Allegrex/VfpuState.java#L2645).

## Verification

- The regression failed before the change because the compiled region stopped after the opening comparison. It now matches interpreter state through the return, with an immediate CC read, CC overwrite and readback, random control masking, source swizzle, undefined control read, and a control write in the return delay slot.
- The web build passed. The unit suite passed 1,266 tests, and all 12 serving tests passed.
- The PSP fixtures `prefix_ctrl`, `vbranch_hazard`, `vbranch`, `undefined` and `prefix_unpack` passed with explicit Wasm and with the interpreter. No game throughput change was measured.

## Execution metadata

- Date: 2026-12-29
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
