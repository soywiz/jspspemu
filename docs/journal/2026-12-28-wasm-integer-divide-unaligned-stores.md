# Keep integer division and unaligned stores in Wasm blocks

## Problem

The Dan’s Crypt replay still slowed during camera changes after [removing the JavaScript recompiler from Wasm execution](2026-12-28-dedicated-wasm-dispatch.md). Sampling warm interpreter handoffs found repeated `DIV` and `DIVU` instructions and overlapping `SWL` and `SWR` pairs.

## Change

Emit signed and unsigned division inside Wasm and write both result registers. Widen signed division to preserve the `INT32_MIN / -1` result and handle a zero divisor before WebAssembly can trap. For unaligned stores, keep control flow in the block and use the existing memory bus to merge each word. Publish outstanding VRAM writes before letting the bus read or change the same memory.

PPSSPP’s `DIV` and `DIVU` edge cases agree with the repository’s hardware fixture. Jpcsp uses a different signed division-by-zero result, so the emitter follows the hardware fixture and JSPspEmu’s interpreter. [PPSSPP Allegrex interpreter](https://github.com/hrydgard/ppsspp/blob/facf1f401c5fe1cf56c66463352c80ec1f2f7419/Core/MIPS/Interpreter.cpp#L959-L988) · [Jpcsp HI/LO operations](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/Allegrex/MduState.java#L126-L156)

## Verification

The new unit cases failed on the previous emitter and passed with the change. They check the signed overflow, zero divisors, the unsigned threshold and both HI and LO. The store test covers each byte offset in RAM and VRAM through an uncached alias and exercises a store in a return delay slot.

In two alternating pairs at 4× with fast-forward disabled, the 455-vblank replay took 8.245–8.273 s cold and 7.783–7.793 s warm before the change. With the new emitter it took 8.255–8.261 s cold and 7.787–7.796 s warm. The results overlap. The new operations extend Wasm coverage and the tested camera slowdown persists.

The build, 1,122 unit tests and 12 web server checks passed. The PSP division, load/store, delay-slot and mirrored VRAM transfer fixtures passed with `--wasm`. The first three also passed with the interpreter. Chrome restored the crypt save at 4× using the regular CPU and GPU workers without a page exception or an error dialog.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
