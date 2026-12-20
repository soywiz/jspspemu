# Advance the PSP random generator once per lane without rebuilding RCX views

## Problem and evidence

After [removing the synchronous texture read](./2026-12-20-resistance-packed-indices.md), Resistance: Retribution was still slow during the first firefight. In a separate 1.815 s sample, 23 GE list polls took about 2 ms and 23 enqueues about 3 ms. CPU profiling in Chrome put 422 of 2,031 samples in generateVfpuRandom, then 360 of 2,023 in another run. A quad drew four values and created four RCX views, temporary arrays and a result slice.

## Change

Decode all eight control registers into local integer state once per instruction. Generate lanes in reverse order, keep the full unsigned input carry and repack the final state once. After a draw, carry fits in the first nibble because the sum is below three times 2³². Only the last destination lane uses the scalar destination prefix. Reading RCX at every instruction preserves guest modifications and saved contexts.

[PPSSPP](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/Core/MIPS/MIPSVFPUUtils.cpp#L1261-L1303) describes the packed state. [Jpcsp](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/Allegrex/VfpuState.java#L2242-L2257) labels its generator temporary. The PSP fixture cpu/vfpu/vrnd supplies the reference words. Switching to host randomness would break them.

## Checks and residual risk

- The new masked quad test failed on four temporary views, then passed with zero. It checks all eight RCX words and the next floating-point quad after consuming the prefix. Build, isolated-server check and 428 unit tests passed. All 33 enabled VFPU PSP cases passed on the interpreter, JavaScript and Wasm backends.
- In the same window overlooking Rotterdam, four alternating 3.9 s runs gave 79, 86, 61 and 79 presentations (old, new, old, new). That is 17.9 vs 21.1 FPS pooled. Smoke, enemies and projectile activity vary. The new function accounted for 18 of 2,020 profile samples. This does not establish full speed or a minimum combat frame rate.

## Screenshots

Same camera and player position at 2×, with moving smoke and enemies.

![Before, Resistance Retribution from the first upstairs firing position](./images/2026-12-20-resistance-vfpu-random/before.png)

![After, Resistance Retribution from the first upstairs firing position](./images/2026-12-20-resistance-vfpu-random/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-20
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
