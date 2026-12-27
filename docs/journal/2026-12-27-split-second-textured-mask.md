# Share masked RGB565 feedback across textured triangles

## Problem

In the Airport Terminal race, projected textured strips writing a mask of `0x0fffff` were the largest source of color feedback copies. Their blending was disabled, so each fragment consumed only the destination bits that the same draw preserved. Texture planes still needed separate draws. Some projected strips had a vertex outside the conservative bounds calculation, so both triangles copied the entire scissor.

## Change

Extend the shared-mask rule to projected and textured RGB565 triangles. Keep each texture plane's draw and its geometry order. Bounded projected strips can share a copy across overlapping triangles. When conservative bounds are unavailable, copy the scissor once for all the texture planes in the batch. With blending enabled, destinations still refresh for overlaps.

## Verification

- The new WebGPU regression compares grouped strips against separate triangle draws at 1× and 4×. It checks every sampled output pixel for a folded strip and one with a vertex beyond the bounds calculation. The previous revision fails the single-copy assertion, reporting three copies.
- Four alternating eight-second replays from the same Airport Terminal driving checkpoint at 4× compared the two feedback paths in one warmed browser. Copies fell from 60.5–60.9 to 51.5 per presented image. Copied pixels fell from about 3.50 million to 2.90 million per image. All four runs presented about 21 FPS in the shared environment, so Split/Second remains in the slow category.
- The trace also found consecutive masked batches to the same target within one submission. This change shares a snapshot within a batch. Reuse between batches would need validity tracking for the copied region and any writes that affect the preserved bits.
- All 68 WebGPU edge tests, 688 unit tests and 12 server tests passed. Both PSP integration cases, `gpu/commands/blend565` and `gpu/stencil/writemask`, passed.

## Execution metadata

- Date 2026-12-27
- Provider OpenAI
- Model Unavailable (not exposed by runtime)
