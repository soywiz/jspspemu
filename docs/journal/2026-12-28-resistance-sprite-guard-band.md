# Classify projected sprites inside the GE guard band

## Problem

Clipping projected sprites takes a large share of the geometry work in the Rotterdam firefight in Resistance: Retribution. The coarse clipper already accepts endpoints safely inside all clip planes. Every other sprite endpoint used the precise GE transform and screen range check, including endpoints whose coordinates let the clipper prove they were inside the hardware screen range. [Clipping profile](2026-12-28-resistance-sprite-clipping-profile.md)

## Change

For depth-clamped sprites, use the existing conservative guard-band calculation when near-plane tracking is inactive. A signed plane flag can be returned from the coarse path when positive W, rounding margins and the allowed horizontal and vertical screen ranges are established. The exact transform still handles endpoints near a plane, outside the conservative guard, behind the camera or without depth clamping. Sprite pairs still reject when either endpoint is outside the hardware screen range, even if it is also behind the near plane. [PPSSPP rectangle clipping](https://github.com/hrydgard/ppsspp/blob/facf1f401c5fe1cf56c66463352c80ec1f2f7419/GPU/Software/Clipper.cpp#L168-L179)

## Verification

- The regression retains a sprite crossing the right plane and drops one entirely outside it. The previous build needed a precise transform for this batch. The new build completes it without one. The same test checks the exact path at a frustum boundary, beyond the screen range and with depth clamping disabled. All 256 focused GPU tests passed.
- In the Chrome replay, the old precise transform produced the same flags for all 119,058 cold and 133,508 warm endpoints that used the newly enabled coarse path. An independent comparison used 4,096 generated batches of 256 sprite pairs with varied matrices, signed viewport scales and coordinates. Both builds retained the same index sequences.
- A Node loop over about two million sprite endpoints per sample produced the same result checksum in both builds. Median time fell from 443 to 90 ms for those input coordinates.
- Alternating Chrome replays at 4× with WebGPU and xBRZ presented 177 frames per run. Playback took 4.634–4.695 s cold and 3.895–3.939 s warm before the change, and 4.510–4.705 s cold and 3.806–4.006 s warm after. The full-scene times overlap, and Resistance remains below full speed.
- The production build and nine rendered PSP fixtures passed, including guard bands, near-plane clipping, rectangles, depth precision, fog and culling. Two control replays and one changed replay returned the same 2,146 VRAM halfwords on the same guest vblanks in order. Separate gameplay captures varied around scene edges, including between control runs. The exact visual checks are the rendered PSP fixtures and the per-endpoint comparison using the same geometry.
- All 155 cases in the first Wasm integration shard passed, including the standalone WebGPU suites. The integrated build passed all 1,201 unit tests and 12 serving tests.

## Investigation notes

- An earlier isolated variant compacted the output of the projected sprite expander after clipping. It produced 177 presentations per run and took 4.812–4.911 s cold and 4.127–4.199 s warm. Its matched controls took 4.780–4.941 s cold and 3.925–4.196 s warm. The compaction is absent from the player.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
