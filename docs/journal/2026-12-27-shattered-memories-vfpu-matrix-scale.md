# Reuse register scratch space for VFPU matrix scaling

## Investigation

Moving on the first snowy street in Silent Hill Shattered Memories (ULES01352) repeatedly executes `vmscl` from two Allegrex blocks. The Chrome CPU-worker profile attributed about 2.2 seconds to the nested multiplication callbacks and another 0.4 seconds to constructing matrix rows. Building and publishing a VRAM page table was also visible on the GE worker. Batching its page marks and eliminating the atomic load on the single-writer side gave 48.9 FPS at 4× against a warmed 48.8 FPS control. The page experiments were discarded.

## Change

When fast VFPU mode has no active prefixes, scale the source register lanes into the matrix scratch buffer, then commit the result. Computing the result before writing the destination preserves transpose and scalar aliasing. Both paths use the same arithmetic conversion for zero, underflow and NaN. Active prefixes retain the implementation that applies S, T and D to the final row. PPSSPP treats the final row separately, while Jpcsp expresses scaling as repeated vector instructions. The PSP matrix fixture and the existing emulator arithmetic determine the behavior retained here. [PPSSPP interpreter](https://github.com/hrydgard/ppsspp/blob/master/Core/MIPS/InterpreterVFPU.cpp#L551) · [Jpcsp VFPU state](https://github.com/jpcsp/jpcsp/blob/master/src/jpcsp/Allegrex/VfpuState.java#L3243)

## Verification

- The regression failed before the change because the unprefixed instruction allocated rows. It now compares the complete register file with the accurate path for 2×2, 3×3 and 4×4 matrices, including a transposed alias, denormals, infinity, NaN and active prefixes.
- The production build, 666 unit tests and 12 serving checks passed. The PSP matrix, prefixes and prefix consumption fixtures passed under the JavaScript dynarec, interpreter and experimental WebAssembly backend.
- At 4× with xBRZ, three six-second street replays with the revised path reached 49.5 FPS and about 82.5% guest speed. Controls measured 45.7, 48.0 and 49.0 FPS. The change removes allocations and delivers a small gain in the warmed scene, which remains below original speed.

## Execution metadata

- Date — 2026-12-27
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
