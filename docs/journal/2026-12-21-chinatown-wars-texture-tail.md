# Keep narrow texture rows in a wider GPU snapshot

## Problem

Grand Theft Auto Chinatown Wars (ULES01347) reached the opening mission. After escaping the submerged car, swimming to the dock and restoring slot 5 on the ramp, every frame downloaded a 256 × 272 region. At 0x04110000, a 64 × 34 pass replaces part of a 256 × 136 surface. A 64 × 64 texture needs the 30 rows below it. The capture code knew how to assemble a wider texture from narrower surfaces but missed the reverse case.

## Change

The [framebuffer](../../src/core/gpu/webgpu/framebuffer.ts) now tracks the source stride in pixels. Copy complete rows in groups up to the next padded source row. Require matching formats, integral pitch ratios, aligned offsets and WebGPU row alignment. Keep the memory fallback for partial writes. PPSSPP's `GPU/Common/TextureCacheCommon.cpp` also distinguishes exact pitch matches from subareas. Here the two pitches coexist within one sampled image.

## Verification and limits

- The new [test](../../test/gpuTest.ts) failed with one download before the change. It now checks zero downloads and compares every GPU copy and serialized pixel against the original surfaces. The build, 536 unit tests, four server checks, 99 integration cases in shard 1/25 and five additional graphics cases passed.
- A Chrome 4× replay went from 42 downloads in 42 frames to zero in 32 frames. A second comparison alternating the old and new paths in one worker measured 23 and 30 frames with downloads, 25 and 30 without them, per 3.8 seconds. The GPU fence absorbed most of the wait. This eliminates the CPU transfer without establishing a frame rate gain.
- Tracing the remaining commands found about 539 full-screen color and depth copies per frame in additive passes. Those require separate testing.
- The physical audio context stalled even in a standalone Web Audio probe. A silent output clock in the test browser delivered 46 callbacks per second and showed active game samples. This does not verify audible quality.

## Screenshots

Slot 5 at 4×, one second after loading with no input. The scene clock and water keep advancing between captures.

![Before, Chinatown Wars on the dock ramp](./images/2026-12-21-chinatown-wars-texture-tail/before.png)

![After, Chinatown Wars on the dock ramp](./images/2026-12-21-chinatown-wars-texture-tail/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
