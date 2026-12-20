# Avoid downloading a full framebuffer for each indexed sprite in Killzone

## Problem

At the first checkpoint of Killzone: Liberation (Europe, UCES00279) Chrome presented 23 frames in 5.10 s. The GE worker called synchronous canvas readback 1,464 times. The busiest reads covered a megabyte at `0x04044000`. The game repeatedly maps channels of its RGBA8888 target through CLUT32 palettes with shifts 0, 8 and 16. The 512×512 declaration made the GPU path reject a 512×272 snapshot even when a 32×272 nearest sprite only sampled visible rows.

## Investigation and change

[PPSSPP](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/GPU/Common/FramebufferManagerCommon.cpp#L474-L479) separates the right margin by compatibility flag. [Jpcsp](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/graphics/VideoEngine.java#L6370-L6379) uses native palette lookup when available. The snapshots here already preserve all 512 columns. No game-specific split was necessary.

- Extended the existing fast sprite bounds check in `gpu_vertex.ts` to exact nearest CLUT32 copies with repeat addressing. Propagated the row bound to the single intact source in `webgpu/framebuffer.ts`.
- Wrapped linear filters may need the last row, and still require the entire view. Partial, misaligned and unbounded sources keep their existing fallback. The queued texture keeps the declared dimensions for addressing and the original words for state capture.

## Checks and remaining work

The new regression failed on the old path (420/421). The build, 421 unit tests, isolated-server check, 48 WebGPU cases and 31 PSP graphics tests passed. Rebooted the same disc in isolated Chrome at 2× with both workers and the default fast path. Reached the first tutorial overlay on both builds. A repeat measurement gave 132 presentations in 5.01 s (26.4 FPS) and 161 downloads across 162 display-target writes. Previously it was 4.5 FPS. Rates varied under concurrent test load.

The remaining synchronization was a two-byte CPU read at `0x040ce040` from the depth region. Preserving that read matters for guest behavior. The game still spends time on dozens of intermediate passes per scene. No claim of full speed or completion of later chapters.

## Screenshots

Selected Spanish, started a campaign without a profile, and waited at the first Chapter 1 Select hint. Independent boots differ in the character idle pose and fading checkpoint text.

![Before, Killzone Chapter 1 map tutorial at the first checkpoint](./images/2026-12-20-killzone-clut32-sprite-rows/before.png)

![After, Killzone Chapter 1 map tutorial at the first checkpoint](./images/2026-12-20-killzone-clut32-sprite-rows/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-20
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
