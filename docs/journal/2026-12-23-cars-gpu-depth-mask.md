# Keep depth lookup and stencil updates on WebGPU

## Problem

The [strip batch](2026-12-23-cars-depth-strips.md) still downloaded two overlapping framebuffers before the GE could use its new stencil. In the Chrome GPU worker, the 512 × 272 scene and translated depth records both referred to one live, immutable snapshot. The scratch strip occupied the final 64 bytes of each 1024-byte LCD row.

## Change

- The [fast renderer](../../src/core/gpu/webgpu/driver.ts) accepts a validated batch only with a complete matching snapshot, clean color and depth, native translation, an active stencil surface and capacity for a deferred transfer. Other draws retain the CPU path.
- The [compute pass](../../src/core/gpu/webgpu/framebuffer.ts) reads the original depth values in native order. It updates the high bytes of the new color snapshot and expands stencil on the current render surface. It leaves scaled RGB and the 32 columns of padding intact. The last 16 pixels per row are retained as a pitched transfer so later commands still observe the original scratch layout. The depth snapshot remains independently readable.

## Checks and limits

- The new [WebGPU regression](../../test/gpuRestoreTest.ts) failed before the new method existed. It checks every packed word and every host stencil byte at scales 1–4, a mismatched depth base, the scratch copy and the absence of a source download. The build, 87 standalone WebGPU tests, 629 unit tests, 12 server tests and 15 targeted PSP graphics cases passed.
- Three instrumented 4× racing frames each changed 125,658 native words. Comparing all 139,264 words in each frame to the CPU expression including padding produced zero differences. Separate timing runs omitted this comparison.
- Chrome with both workers, slot 2 and Cross held for 5.5 seconds presented 153 WebGPU frames in 6.033 seconds (25.4 FPS, 306 vblanks), previously 22.8 FPS. The game remains in the slow group. The exposure sampler still synchronizes the previous LCD, scratch and fogged scene together. One trace took 12.5 ms to resolve those three views.

## Execution metadata

- Date — 2026-12-23
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
