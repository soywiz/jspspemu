# Preserve scaled detail across a point probe and two scanout pages

## Problem

After [repairing the road shadow](2026-12-23-origins-shadow.md), Silent Hill Origins still looked like native output on a 1920 × 1088 surface. The GE renders a scene at `0x0404C000`, adds grain and copies it to a pair of 480 × 272 RGB565 pages on a 1,024-pixel pitch. The second page starts at X 480. The old [tiled LCD copy](2026-12-23-dante-display-grid.md) required its first destination X to be zero.

## Trace and change

Comparing the sprite UVs with page-local positions made both texture bindings report 4×. The image still contained 11,995 large green-channel transitions on columns divisible by four and zero on the other three phases. Sampling intermediate WebGPU color attachments found thousands of transitions on each phase before a single through-mode point at (480, 0) in a different target at `0x04000000`. The point inherited a 272-row scissor. Publishing that entire range replaced the overlapping scene starting at row 152. The next pass rebuilt its color from the native snapshot.

The [driver](../../src/core/gpu/webgpu/driver.ts) now tracks the bounds of small through point batches. It matches the [shader](../../src/core/gpu/webgpu/shaders.ts) by snapping to the lower integer coordinate after fixed-point truncation and including the entire scaled pixel. Projection, weights, morphs, software rasterization, unsupported formats and large batches retain conservative tracking. The existing display-copy ownership checks still apply to both pages.

[PPSSPP draws a point at its converted drawing coordinate](https://github.com/hrydgard/ppsspp/blob/ee224a78aaec4f103eb1fc0cc41f6273b3336f10/GPU/Software/Rasterizer.cpp#L2229-L2279). [Jpcsp's software draw switch](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/graphics/RE/software/RESoftware.java#L315-L332) handles sprites but has no point path to compare there.

## Verification

- Two [WebGPU regressions](../../test/gpuEdgesTest.ts) failed independently. The second page sampled native green instead of a red subpixel. A point on row 7 marked rows starting at zero. The tests now check both subpixels, fallback after a CPU write, the point color, exact rows and validity of the adjacent scanout. An initial assertion on pending VRAM ownership also failed on the fixed mapped-readback path in Deno because selecting the target can legitimately resolve the original bytes. The test checks the live surface instead.
- Chrome returned 4× for twelve consecutive alternating copies. At the second page the counts went from [12088, 0, 0, 0] to [4015, 3786, 3766, 3719] using the [column phase check](2026-12-23-game-debugging-workflow.md#4-trace-graphics-from-list-to-presentation). The game subsequently reached the burning house and saved to slot 4 there. The cost of the blur passes inside the house is separate.
- The web build, 81 standalone WebGPU cases, 621 unit tests, 11 server checks and the deduplicated set of 114 PSP GPU autotests passed.

## Screenshots

European disc ULES00869, same slot 2 beyond the sign, JS dynarec and both workers in Chrome at 4×. Captured the second page (`0x040D43C0`) about 1.7 seconds after requesting load. The grain and fog animate. Compare the outline of the jacket and the edges of the branches at native image size.

![Before, the second page repeats the same scene sample across four columns](images/2026-12-23-origins-scanout/before.png)

![After, the character and the branches retain subpixel detail](images/2026-12-23-origins-scanout/after.png)

## Execution metadata

- Date — 2026-12-23
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
