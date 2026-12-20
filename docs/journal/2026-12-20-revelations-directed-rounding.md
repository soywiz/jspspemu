# Keep linked worker blocks running with directed FPU rounding

## Problem

After [removing most depth downloads](2026-12-20-revelations-depth-palette.md), the ship tutorial in Prince of Persia: Revelations was spending most of the second in the main game thread. The worker attempted about 1.96 million block dispatches per second. None ran. Samples showed matching PC entries in the compiled table, coherent RAM, Fast precision and FCR31 set to round toward zero. The guard for native scalar arithmetic rejected every compiled block, including integer and VFPU code.

## Change and investigation

[PPSSPP manages the rounding mode around compiled IR](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/Core/MIPS/IR/IRFrontend.cpp#L270) and [Jpcsp adjusts individual results](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/Allegrex/FpuState.java#L140). WebAssembly f32 arithmetic uses nearest rounding. The worker now samples the guest rounding mode on entry and uses the existing CPU helpers for directed ADD.S, SUB.S, MUL.S and DIV.S on its live register view. CTC1 still exits compiled code. Conversion and square root already used helpers. Accurate precision, enabled exceptions and flush-to-zero retain their previous fallback.

## Verification

The six-instruction regression failed on the first dispatch before the change. It reuses the same code across all four modes, compares raw result bits, PC and FCR31 against the JavaScript dynarec, and checks the disabled cases. The build, 353 unit tests and nine PSP FPU cases passed in normal, interpreted and Wasm runs.

At 2×, two pairs of fresh browser restores from slot 5 covered guest seconds 389–403 with no input. The first pair went from 24.52 to 25.52 FPS. The second toggled only the entry guard and went from 24.67 to 25.38 FPS. The worker executed about 65 million guest cycles per second through the compiled table. Emulated time advanced at 99–100% in both paths. The release build accepted sword attacks and advanced to the blocking tutorial. Moved the local game from `0. no-boot` to `ingame`.

## Remaining risk

The gain is modest. The additional conditional applies to each of the four arithmetic operations even in nearest mode. The measurements cover the opening fight and do not establish a sustained frame rate across the campaign.

## Execution metadata

- Date: 2026-12-20
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
