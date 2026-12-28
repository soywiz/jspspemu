# Keep quad matrix products and triple transforms in Wasm

## Problem

Spider-Man 3 advances the PSP clock below full speed at 4× in the saved combat scene. The import trace over vblanks 8818–8944 counted 446,508 unprefixed `VMMUL.Q` and 256,524 unprefixed `VTFM3.T` calls through JavaScript. The earlier [scalar conversion experiment](2026-12-28-spider-man-wasm-scalar-truncation.md) did not improve the combat replay.

## Change

The block emitter reuses the full quad transform's ordered double-precision dot products for a 4×4 matrix product and a full triple transform. The matrix product loads the left matrix once and reuses the right-hand vector for each group of dots. It validates every result before writing the destination, allowing aliases on either input. It preserves the existing sign of zero handling and uses the existing helper for active prefixes, non-finite results, and denormal results. Other input widths retain their existing path. Checked indexing and prefix behavior against [PPSSPP at 29f0a23](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/MIPS/InterpreterVFPU.cpp#L509) and [Jpcsp at 00ac4d6](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/Allegrex/VfpuState.java#L3141).

## Verification

- The new regression fails on the original code because the finite quad product and triple transform call JavaScript. It verifies overlapping matrices and vectors, inherited destination masks, exceptional values, prefix consumption, and a quad transform in the delay slot of the same block.
- A second import trace over the same combat window recorded zero JavaScript calls for the quad product and full triple transform, down from 703,032.
- In two alternating Chromium comparisons, the cold median fell from 3175 to 3079 ms and the warm median from 2933 to 2866 ms over the same 126-vblank window. Throughput rose 3.1% cold and 2.3% warm. The 14 matched samples each recorded 378 enqueues and 156 presentations. The captures were byte-identical. Two runs presented fewer frames and were excluded.
- The production build, 944 unit tests and 12 local server tests passed. All 41 enabled FPU and VFPU fixtures passed on each of the Wasm, JavaScript and interpreter backends.
- The warm scene still advances at about 73% of the nominal PSP refresh rate at 4×. The game remains in the slow category.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
