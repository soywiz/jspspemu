# Compile leading-one counts and byte swaps in Wasm

## Problem

An instruction-emitter probe found that CLO, WSBH, and WSBW stopped a Wasm block and sent control to the interpreter. All three are register-only Allegrex instructions.

## Change

CLO counts leading zeros after inverting the operand. The two byte swaps use opposite rotations and complementary masks to select the required bytes. The emitter retains the original delay-slot and zero-register handling. The interpreter fallback regression now uses SYNC so it still exercises a genuine fallback. The reference interpreters agree on the register results. [PPSSPP interpreter](https://github.com/hrydgard/ppsspp/blob/facf1f401c5fe1cf56c66463352c80ec1f2f7419/Core/MIPS/Interpreter.cpp#L871-L889) · [PPSSPP byte swaps](https://github.com/hrydgard/ppsspp/blob/facf1f401c5fe1cf56c66463352c80ec1f2f7419/Core/MIPS/Interpreter.cpp#L1072-L1092) · [Jpcsp register operations](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/Allegrex/GprState.java#L510-L553)

## Verification

- The regression fails on the previous emitter and passes with the new instructions. It compares all destination registers against the interpreter for leading-one ranges, mixed bytes, zero-register destinations and an in-place swap in a return delay slot.
- In a headless loop of 720,000 affected instructions per sample, warmed runs took 8.7–9.3 ms before and 0.8–1.2 ms with the new emitter. Two alternating runs per build gave identical register values and zero compiled JavaScript regions. The first benchmark used accurate VFPU precision with shared memory, causing both builds to interpret the loop. The reported samples explicitly enabled the shared-memory Wasm path and counted successful dispatches.
- The web build, 1,234 unit tests, 12 serving tests and eight PSP ALU and delay-slot fixtures passed. The PSP fixtures passed with both Wasm and the interpreter. The probe checks representative instruction encodings. It does not establish full opcode coverage or a game frame-rate gain.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
