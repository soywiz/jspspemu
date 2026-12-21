# Share framebuffer reads between disjoint masked sprites

## Problem

Silent Hill Shattered Memories (ULES01352) assembles a 128 × 256 RGB565 image using two color masks. Each pass draws four adjacent 32-pixel strips. For every strip we copied the entire 256 × 256 scissor to read the old destination color. At 4× that cost eight copies of 1024 × 1024 RGBA pixels per image, or 32 MiB before the actual draws.

## Change

- In `src/core/gpu/webgpu/driver.ts`, reuse the through sprite bounds check for signed short positions. Within one batch, compare each visible sprite with the union of all earlier bounds. Disjoint sprites share a single copy restricted to their collective extent. Overlaps, wrapping, uncertain bounds and precise mode keep the original sequence.
- Each mask still sees the preceding pass. [PPSSPP](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/GPU/Common/DrawEngineCommon.cpp#L1601-L1605) flushes between rectangle self-reads. [Jpcsp](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/graphics/VideoEngine.java#L3049-L3063) expands endpoint pairs into quads. This optimization leaves the geometry, texture barriers and mask arithmetic intact.
- A TRXKICK after these passes copies 64 × 256 32-bit words from 0x04170000 to RAM at 0x08bb4780. The destination excludes the [VRAM transfer path](./2026-12-20-burnout-resident-transfer.md). The single synchronous read per image remains expensive. In the doctor's office the analogous copy starts at 0x0404c000.

## Verification and limits

- The new `test/gpuEdgesTest.ts` regression saw four copies where one was expected. After the change it checks the reduced width and compares host pixels with precise mode, including a final sprite that returns to the first strip. The overlapping case needs all four copies. The build, 475 unit tests, both server checks, 55 WebGPU tests and 35 PSP graphics cases passed.
- Chrome loaded slot 1 on a fresh page. Walking for 5.1 s at 4× went from 1,080 copies at 1024 × 1024 to 272 at 512 × 1024, or 4 MiB per image. The first runs had 136 and 137 presents. Graphics tests were running during the latter. Repeating alone gave 139 presents, 276 copies and 138 readbacks in 5.106 s. This is a bandwidth reduction with little measured change in FPS.
- At the walking prompt 1×, 2× and 4× gave 156, 153 and 134 presents in approximately 5.05 s each. The 4× run advanced 303 vblanks in 5.06 s. The previous [2× measurement](./2026-12-20-display-page-padding.md) predated several other renderer changes. The game remains in the slow group pending further measurements.

## Screenshots

First snowy street at 4×, 3.57 s into holding forward from slot 1. Snow and idle animation vary slightly. The flashlight and crate edges should agree.

![Before, Shattered Memories walking toward the crates across the snowy street](./images/2026-12-21-shattered-memories-masked-sprites/before.png)

![After, Shattered Memories walking toward the crates across the snowy street](./images/2026-12-21-shattered-memories-masked-sprites/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
