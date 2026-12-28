# Reduce fragment work in the Logan’s Shadow ship fight

## Problem

The first ship fight in Syphon Filter Logan’s Shadow (Europe, UCES00710) remains GPU-limited at 4×. In a bounded GPU timestamp capture, 67.90 ms of 74.65 ms of sampled render-pass time were spent on the two 512-wide RGBA5551 scene targets. A separate draw count from the capture window found that two lit, fogged and dithered mesh configurations submitted about 4.57 million of 5.06 million indices. One used GE strip culling and depth clamping. The other allowed texture magnification. [WebGPU timestamp queries](https://gpuweb.github.io/gpuweb/#timestamp)

## Change

Keep fixed vertex and fragment effect masks for those two complete configurations, with separate cache keys. Other effect combinations keep the existing selection. The base-level sampler skips derivatives when minification and magnification filtering agree and reconstruction is disabled. Bilinear taps use a signed texel difference and preserve the GE's four fractional bits and the truncation after each axis.

## Verification

- The pipeline regression initially shared both configurations with the ordinary mesh pipeline. It now checks distinct keys, reuse of exact matches, identical vertex and fragment effect masks, and selection of the general mesh path after an extra effect is enabled.
- Exhaustively compared the old and new interpolation for all 1,048,576 combinations of two unsigned-byte texels and a four-bit weight. The results matched.
- Replayed guest vblanks 25466–25576 from slot 5 in isolated Chrome at 4× with xBRZ and the JavaScript dynarec. Applied the same right-trigger and analog sequence on each run. Warm controls took 3.284–3.294 s. The specialization and derivative bypass together took 3.158 s in two runs. A follow-up alternated the original and revised bilinear arithmetic and measured an additional reduction from a warm median of 3.175 s to 3.137 s. The final build took 3.128–3.139 s in three warmed runs, about 4.8% less elapsed time than the earlier warm controls.
- The game captures from the timed replay had small localized differences. All ten selected PSP fixtures passed, covering exact texturing and lighting, nearest and bilinear filtering, mip selection, fog, dithering and clipping. The build, 862 unit tests, 12 serving tests and 121 standalone WebGPU tests passed.
- The replay still advances the guest clock at about 59% of real time. Logan’s Shadow stays in `5. slow`.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
