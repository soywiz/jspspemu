# Avoid restoring the destination of a complete LCD copy

## Problem

The first floor of the burning house in Silent Hill Origins ULES00869 remained slow at 4×. The [previous change](2026-12-23-origins-scanout.md) kept the source at render resolution. A GPU worker trace still timed 741 ms in 22 uploads of the two RGB565 display pages over 1.96 seconds. Each upload expanded the old image on the CPU immediately before a full replacement.

## Change

The [driver](../../src/core/gpu/webgpu/driver.ts) uses the existing checked tiled display copy and requires unmasked RGB, copy logic, unweighted non-indexed sprite pairs, one region and a rebased page. The [framebuffer](../../src/core/gpu/webgpu/framebuffer.ts) skips filling missing rows only if that region covers the entire 480 × 272 RGB565 target. No sticky flag or game-specific setting is involved.

## Verification

- Restore slot 4 in the Chrome test profile, just inside the front door looking toward the stairs. The slot was saved in the house after skipping the exterior cutscene. The game resumed with continuing fire animation. With JS dynarec, both workers, 4× and no input or profiling wrappers, the previous build delivered 54 frames in 4.834 s (11.2 FPS, 0.187× guest speed). The new build delivered 82 in 4.817 s (17.0 FPS, 0.284×). A separate trace found no uploads of either display page. This is a sample from one machine. Several full texture reads per frame still stall the GE.
- The [WebGPU test](../../test/gpuEdgesTest.ts) originally counted one display read for a complete copy. It now counts zero. Clipping a single column still requires one read and preserves the red guard pixel. All 82 standalone WebGPU cases, 621 unit tests, 11 server checks, 15 targeted PSP GPU tests and the build passed. No visual difference was intended.

## Execution metadata

- Date — 2026-12-23
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
