# Emit adjacent Wasm word stores as SIMD transfers

## Change

Four `SW` or `SWC1` instructions that use adjacent registers and adjacent displacements can copy sixteen bytes from the register file in one Wasm SIMD load and store. Enable that transfer inside the existing coherent RAM and scratchpad guard. Both ascending and descending word stores qualify when the order of the registers matches the addresses. Keep sequences involving integer register zero on the scalar path. The guarded fallback retains individual bus transfers in guest order, including device writes. The existing cycle check and alignment behavior are shared by both paths.

PPSSPP implements `SW` and `SWC1` as raw word stores with separate MMIO handling. Jpcsp dispatches each guest word store to its CPU implementation. The optimization uses the emulator's existing address and bus rules. [PPSSPP word stores](https://github.com/hrydgard/ppsspp/blob/facf1f401c5fe1cf56c66463352c80ec1f2f7419/Core/MIPS/Interpreter.cpp#L602-L612) · [PPSSPP FPU word stores](https://github.com/hrydgard/ppsspp/blob/facf1f401c5fe1cf56c66463352c80ec1f2f7419/Core/MIPS/Interpreter.cpp#L706-L716) · [Jpcsp instruction dispatch](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/Allegrex/Instructions.java#L4359-L4375)

## Verification

The focused regression failed on the original emitter's module-size assertion. It passes for both guest directions and checks raw FPU values, scratchpad, uncached RAM aliasing, guest instruction budgets, and MMIO address and value order. The test keeps all stores that observe integer register zero in the same block.

The production build, 1,646 unit tests, and 14 server checks passed on the rebased change. The PSP load and store, FPU arithmetic, FPU control, VFPU prefix, and thread scheduling fixtures all passed with Wasm and with the interpreter.

An isolated shared-memory WebKit worker ran an 89.1 million-instruction loop containing ascending integer stores and descending FPU stores. Three independent workers per variant measured the median of six warm runs. The control medians were 49.43–50.67 ms and the SIMD medians were 20.55–22.16 ms. Across a synthetic batch of 256 regions, the binary size fell from 711,350 to 557,238 bytes. The per-worker median emission times were 25.95–27.87 ms and 22.39–22.59 ms respectively. The saved words and exit PC matched, with zero generated JavaScript regions.

A broader variant also vectorized descending loads. Its first WipEout Pure replays were consistently slower than the nearby controls, so descending loads kept their existing emission. Retested the store-only candidate from the same Vineta K FEISAR save at guest vblank 4,283 for 210 vblanks in headless WebKit with 4× WebGPU, xBRZ, dedicated CPU and GE workers, and post-processing disabled. The control reached 29.60 FPS on first restore and 31.81 FPS on repeat. The candidate reached 32.28 and 33.05 FPS. The sampled time inside Wasm was 61 and 50 ms for the candidate, compared with 72 and 94 ms for the control. These samples represent one in 32 dispatches and cover slightly different guest cycle counts. The longest first-restore vblank was 171 ms for the candidate and 254 ms for the control. All runs reported zero generated JavaScript regions and Wasm failures. The opening straight remains below full speed at these settings.

## Execution metadata

- Date `2026-12-30`
- Provider OpenAI
- Model `Unavailable (not exposed by runtime)`
