# Reduce CPU exits during Dante's Inferno combat

## Investigation

With the 4× LCD fix in place, the Spanish disc's first fight presented 102 frames in 5.80 s after restoring slot 1 in Chrome. The CPU worker spent only 463 ms in GE waits and the GPU worker made no synchronous canvas downloads. Disabling the linked blocks experimentally gave 115 frames. The main thread repeatedly left shared Wasm execution for COP1 comparisons, vector sorts and the RTC syscall. In 2.412 s, 477,731 exits went to the current tick import, 65,278 to VSRT2 and over 100,000 to just three C.NGT.S sites.

## Change

- Added unordered comparisons to the [worker block compiler](../../src/core/cpu/cpu_wasm_blocks.ts). Negating ordered greater-than or greater-or-equal keeps the NaN cases. Direct branch hazards stay in the JS dynarec. See [PPSSPP](https://github.com/hrydgard/ppsspp/blob/ee224a78aaec4f103eb1fc0cc41f6273b3336f10/Core/MIPS/Interpreter.cpp#L1224) and [Jpcsp](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/Allegrex/FpuState.java#L338).
- Linked VSRT1 through VSRT4 and reuse scratch storage for unprefixed quads in fast mode. Stage both pairs before writing and keep the original word on ties according to the [PPSSPP operand order](https://github.com/hrydgard/ppsspp/blob/ee224a78aaec4f103eb1fc0cc41f6273b3336f10/Core/MIPS/InterpreterVFPU.cpp#L1313). Jpcsp uses float min and max on quads.
- [RTC polling](../../src/hle/module/sceRtc.ts) writes two aligned words in coherent main RAM without creating streams. Keep the low carry separate and retain the [300-cycle cost](https://github.com/hrydgard/ppsspp/blob/ee224a78aaec4f103eb1fc0cc41f6273b3336f10/Core/HLE/sceRtc.cpp#L280). Other addresses use the original path.

## Verification and limits

Each new test failed on the old path. Tested branch annulment, NaNs, signed zero, overlapping VFPU registers, prefixes, tick rollover and the guest clock. A temporary stream assertion initially leaked into other tests because the descriptor was non-configurable. The corrected test isolated the allocation. Build, all unit and server tests, 41 interpreter and 45 Wasm PSP tests, plus 58 JS PSP cases covering display, RTC and floating-point operations passed.

Repeated cold 5.8 s windows at 4× yielded 130 presentations after the comparisons, 133 with sorting and 135 with direct tick stores. Differences of a few frames can be timing noise. The final window advanced 204 VBlanks in 5.82 s, still below real time. In the Bink intro the PSP clock advanced 2.56, 2.71 and 2.60 s in consecutive three-second windows with fast-forward off, on and off. The Bink thread stayed alive in each sample. Dropping host pacing has little effect here.

## Execution metadata

- Date — 2026-12-23
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
