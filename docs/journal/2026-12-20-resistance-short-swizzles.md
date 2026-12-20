# Apply valid T selectors directly to short VFPU vectors

## Investigation

In the Rotterdam firefight the CPU frequently multiplied three-component vectors by T with selectors 0xc0, 0xd5 and 0xea. These broadcast X, Y and Z. The unused W selector caused the old quad-only optimization to miss these operations. The fallback copied and transformed both sources and allocated an output array.

[PPSSPP](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/Core/MIPS/InterpreterVFPU.cpp#L127-L151) iterates only active lanes and checks the selected register against vector width. [Jpcsp](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/Allegrex/VfpuState.java#L763-L817) also separates the target load by width.

## Change and checks

In fast mode, validate the selectors of the lanes actually used by the instruction. Valid pure swizzles now reuse the existing direct arithmetic path for shorter vectors. Invalid selectors and modifiers retain the general prefix path. All operands are read before overlapping destinations are written.

- The extended regression failed on the old pair path. It checks all 256 masks for pairs, triples and quads across addition, subtraction and multiplication against accurate mode, including overlap, invalid selectors, infinity, tiny inputs and prefix consumption. Build, isolated-server check, 428 units and 33 PSP VFPU tests on each of the three backends passed.
- With separate registers in the Chrome CPU worker, 150,000 triple multiplies cycling those three broadcasts took 26.5–28 ms after warm-up, then 7–7.2 ms with the direct path. The accumulated result matched.
- No measurable end-to-end gain in the changing firefight. In four consecutive 4.4 s samples the original path presented 215 frames in total and the new one 204. A second comparison alternating ten shorter windows yielded 246 vs 244 in about ten seconds per variant. The first attempt at switching methods had not replaced the active function and was discarded. Resistance remains in the slow group. The original GE timeout did not recur in the second session.

## Screenshots

The same rooftop target at 2× with the earlier RCX change active in both captures. Smoke and enemies continued moving during measurement.

![Before, Resistance Retribution looking across the Rotterdam street](./images/2026-12-20-resistance-short-swizzles/before.png)

![After, Resistance Retribution looking across the Rotterdam street](./images/2026-12-20-resistance-short-swizzles/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-20
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
