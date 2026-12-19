# Render Vice City Stories below the PSP display boundary

## Prompts

> cuando termine sigue cojn grand theft auto

## Problem

The European release now booted past the earlier branch error. In the first mission at Fort Baxter the minimap, legs and instructions ended in a black band. The GE set a 512×320 viewport and a region ending at (511,319) for its color target at 0x04088000. The scene and depth pitches put the start of depth exactly 320 color rows later. The renderer stopped at 272. Two sprite passes then sampled V coordinates up to 320.

## Change

Separate attachment capacity, target rows and the 272-line LCD. Grow attachments when the GE declares a taller region within its pitch, up to 512 rows. Use the resulting height for projection, scissoring, color, stencil, depth and readback packing. Keep the screen copy at LCD height. The snapshot pool replaces recycled buffers of a different size and can still read outstanding snapshots with their original layout.

[PPSSPP's size estimator](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/GPU/Common/FramebufferManagerCommon.cpp#L276-L318) also considers the region, pitch and viewport. Using the scissor alone would give 321 rows in this scene and 307 in the minimap pass.

## Verification and risks

The regression initially produced 272 instead of 320. It checks both planes, dispatch size, returning to a standard target, the 2× LCD copy and recycling. Build, 282 unit tests, server checks and five WebGPU PSP tests passed. A browser restore showed the full minimap and character, and mounting the motorcycle showed the complete airport objective. A new maximum height reallocates the attachments and may cause a one-time hitch. Scissor-only tall targets with no region remain outside this change. Two texture captures per frame still touched the neighboring depth buffer and forced downloads.

## Execution metadata

- Date: 2026-12-19
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
