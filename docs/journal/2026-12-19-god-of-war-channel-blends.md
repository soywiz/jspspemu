# Use native RGB channel write masks for fast RGBA8888 blends

## Problem

The first Attica fight requests source alpha plus fixed white destination and protects the entire blue channel (PMSKC 0xff0000). The feedback path was copying the screen once per triangle for this operation. A twelve-second sample at 2× recorded 1,725 such copies per second plus another 44 with standard alpha blending.

## Change

Translate all eight whole-channel combinations to WebGPU write enables when native blending is available in Fast RGBA8888. Partial bytes, precise masked blending and masked 16-bit surfaces retain shader feedback. The existing pipeline cache key includes the write mask.

Compared PPSSPP's ConvertMaskState in GPU/Common/GPUStateUtils.cpp at cde820ca0632f70551369189e8f29146da5858c1 and Jpcsp's BaseRenderingEngineFunction at 00ac4d6daedd89c0492093ae83fb0d3d819af414. Both use host channel masks for whole channels.

## Verification

The new unit test failed before the change. The build, 269 unit tests and five GPU cases passed (stencil/writemask, texfunc/blend, commands/blend, commands/blend565 and primitives/lines). Repeating the instrumented fight with the same experimental CPU removed the measured feedback copies and recorded 27.8 flips/s. Combat inputs and enemies vary, so this is not a controlled FPS gain.

A separate eight-second recording on the default JavaScript CPU showed visible effects and HUD during attacks. All 198 sampled presentations advanced in order with no fallback to RAM. Native blending can round differently from the integer shader. Other stages and games remain untested.

## Execution metadata

- Date: 2026-12-19
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
