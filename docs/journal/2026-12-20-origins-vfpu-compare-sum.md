# Avoid temporary operands in VFPU comparisons and reductions

## Evidence

Chrome attributed 330 of 2,784 CPU worker samples to `readVfpuBits` in VFAD and VSLT on the first playable street in Silent Hill Origins. A short counter run showed a repeated T prefix of [0,0,0,0] on VSLT, then ordinary four-lane VFAD operations. GPU readback had already been reduced to a single pixel per frame.

## Change and reference

Reuse the existing scratch lanes in comparisons, VFAD and VAVG. In fast mode compare directly with a constant zero only for the matching prefix and read all lanes before any destination write. Direct sums with no prefixes retain the usual dot-product fallback for cancellation, subnormal and non-finite results. The weighted prefix path still applies in accurate mode.

[PPSSPP VFAD](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/Core/MIPS/InterpreterVFPU.cpp#L1476-L1495) rewrites the T prefix. [Jpcsp doVFAD](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/Allegrex/VfpuState.java#L2560-L2576) also distinguishes direct sums from accurate dot products. The comparison path keeps NaNs unordered.

## Verification and limits

- A new allocation guard failed before the change. It checks overlap, T prefix consumption, invalid swizzles and agreement with the accurate path for integer-valued comparisons. Added average and cancellation checks.
- Build, 439 unit tests, server checks and 33 VFPU PSP tests in each of interpreted, JavaScript and Wasm modes passed.
- A live replacement of methods from a second worker bundle stopped presenting frames. Discarded that run. Rebooted from the ISO with the new build and reproduced the same street. At 2× in headless Chrome, 110 frames in 5.100 s became 138 in 5.103 s (21.6 to 27.0 FPS). The latter sample overlapped startup of a separate visible test window. These are short samples, not sustained rates.
- The visible window uses an isolated profile. No state was saved or restored. Further checking is needed while moving.

## Screenshots

The two boots show the first street before any movement. The fog differs across runs.

![Before, Silent Hill Origins first street after choosing New Game](./images/2026-12-20-origins-vfpu-compare-sum/before.png)

![After, Silent Hill Origins first street after choosing New Game](./images/2026-12-20-origins-vfpu-compare-sum/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-20
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
