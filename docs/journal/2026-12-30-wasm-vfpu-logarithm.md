# Execute VFPU base-2 logarithms in Wasm

## Change

`VLOG2` previously used the JavaScript VFPU helper inside the compiled block. The unprefixed instruction now calls a shared Wasm routine. Pass packed input and output registers so every block can use the same implementation. Read all active source lanes before writing any result. Active prefixes still use the existing helper, and each form retains its guest instruction budget.

Use the existing logarithm coefficients and fixed-point interpolation. Select the coefficient precision using the input exponent, preserve the two directions of rounding, and preserve the signed-zero, subnormal and non-finite rules. PPSSPP documents the PSP coefficient precision and rounding. Jpcsp confirms the lane-wise operation and uses Java's logarithm implementation. [PPSSPP VFPU math reconstruction](https://www.ppsspp.org/news/vfpu-math-re/#log2-the-hardest-one) [Jpcsp VLOG2](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/Allegrex/VfpuState.java#L2180-L2185)

## Verification

The focused regression failed on the previous host call. The new implementation matches the interpreter in shared-memory and headless Wasm across exponent and mantissa boundaries and special values. It covers the quad instruction in a return delay slot, narrower in-place results, and inherited prefixes. The hardware `cpu/vfpu/exact` fixture and four vector and prefix fixtures passed with Wasm and the interpreter. The full unit suite passed 1,722 tests, all 14 server checks passed, and the production build passed.

An isolated WebKit worker computed 10.24 million logarithms per timed sample. Three launches per variant agreed on the results and generated zero JavaScript regions. The warmed medians were 327.69–329.56 ms with the JavaScript helper and 82.47–82.50 ms with the compact Wasm call. The first native draft emitted every lane call at every instruction and took 75.40–75.88 ms, but its synthetic 256-region compilation batch grew to 676,827 bytes. The compact batch used 144,347 bytes against 113,627 bytes in the original build. Its warmed emission medians were 7.01–7.27 ms against 4.85–5.14 ms in the control. This workload is deliberately dominated by `VLOG2` and measures the instruction path.

A turbo smoke test replayed 240 vblanks of the Juiced 2 race at 4× with WebGPU and xBRZ. The repeat presented 239 images at 45.72 FPS in headless WebKit and 54.79 FPS in Chromium. Both reported zero Wasm failures or generated JavaScript regions. The replay verifies that the new build runs the route. The instruction's effect on game frame rates remains unmeasured.

## Execution metadata

- Date `2026-12-30`
- Provider OpenAI
- Exact model `Unavailable (not exposed by runtime)`
