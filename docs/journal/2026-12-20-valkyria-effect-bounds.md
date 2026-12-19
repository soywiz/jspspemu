# Reuse small RGBA8888 effects in Valkyria Chronicles II

## Problem

The first battle in Mellvere ran near 30 FPS, yet the GE spent about 424 ms per second downloading snapshots in the sampled window. The draw region, viewport and scissor all described 128×64 images at 0x04088000, 0x04090000 and 0x041e6000. Treating them as 272, 272 and 208 rows respectively included unrelated VRAM. A cold start and an isolated slot 1 restore both reached the same battle.

## Change and investigation

Use the full region when its width matches the narrow stride, the viewport agrees on both dimensions and the scissor fits. A smaller scissor alone cannot shrink the surface. This follows the size checks in [PPSSPP](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/GPU/Common/FramebufferManagerCommon.cpp#L276-L318). Jpcsp also limits sprite height using the scissor in VideoEngine.

Changing the extent alone still downloaded depth on every frame. A real WebGPU test caught the fallback from restore to upload. Short RGBA surfaces had been treated as clipped at the end of eDRAM. Track actual truncation separately so a complete effect can use the current GPU snapshots. Keep the existing fallback for clipped RGBA targets.

## Verification

- The unit regression initially reported 272 instead of 64. The translated-bank test then failed on an unexpected download. After both changes the build, 320 unit tests, server check, 12 selected PSP GPU cases and all five WebGPU restore tests passed. The latter compare actual pixel values at 1× and 2×.
- At 2× in the first controllable position, frames 3, 10, 32 and 55 matched the earlier output pixel for pixel. The 350–360 s guest window went from 29.89 to 29.90 FPS. Downloads fell from about 75 to 45 per second, taking about 125 ms per second in the new sample. The remaining reads came from capturing the unused end of a 512-row texture.
- Later missions and effects with mismatched viewport dimensions were not measured. This change targets the transfer cost and preserves the rendered image.

## Execution metadata

- Date: 2026-12-20
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
