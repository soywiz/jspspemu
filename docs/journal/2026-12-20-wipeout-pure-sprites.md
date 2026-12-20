# Group through sprites which stay inside a narrow framebuffer

## Problem

After [removing redundant RGB565 copies](2026-12-20-wipeout-pure-rgb565.md), WipEout Pure still issued about 1,855 draw calls per frame on the starting grid. Two passes on 256-pixel targets each drew 660 additive rectangles. The scissor permitted wrapping, yet even the widest visible sprite ended at x = 245. The driver split the batches just because a second row was possible.

## Change

In fast mode, test the actual through vertices against the color pitch. Clip each visible rectangle to the first region before accumulating its bounds so invisible geometry cannot expand the dirty VRAM interval. Draw the original indices in one call. A crossing edge or unavailable position falls back to the original order, as do framebuffer feedback, per-primitive texture planes and four-bit stencil steps. The driver leaves texture barriers intact. PPSSPP's `DrawEngineCommon.cpp` also handles rectangle self-reads at a separate flush boundary.

## Verification and limits

The new 2× WebGPU test initially saw three calls instead of one. It now compares 2,304 pixels against the ungrouped result, checks a sprite ending right at the pitch, and verifies that a crossing red sprite lands one row down before a later green sprite draws over it. A partial write mask still splits the draws. All 12 standalone edge tests, 335 unit tests, the server check, seven PSP graphics cases and the build passed.

Restored the same isolated slot 5 at Vineta K without input and measured guest seconds 324–342 at 2×. The instrumented run averaged 529 draws per frame, 26.50 FPS and 97.6% emulated speed, up from 25.11 FPS and 94.4%. In the production build the ship moved at 28 FPS on the straight, then dropped to 8 near the first bend. That section uses a different 4,010-index strip with destination alpha. Its cost still needs investigation.

## Execution metadata

- Date: 2026-12-20
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
