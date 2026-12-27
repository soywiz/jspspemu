# Keep hardware source-over with the RGBA4444 stencil test

## Problem

Power Stone 2 uses source-over with two stencil configurations in the opening ruins arena. Both use an equality test. One increments stencil on failure and the other clears it on a depth failure. With the previous fast path, the slot 5 replay made about 2,773 framebuffer copies per image and presented 3.9 FPS at 13% guest speed.

## Change

The fast RGBA4444 source-over case accepts the stencil test. Source alpha supplies both blend factors, and the WebGPU depth-stencil attachment continues to perform the comparisons and writes. The color-mask, logic operation and dither guards and the precise blend option continue to select the appropriate paths.

## Verification

- The new GPU regression stamps stencil on one half of a sprite, blends into those pixels and clears the stencil on pass. A second draw tests that the first blend really updated stencil. The old fast path issued one destination copy. The new path issues zero, preserves the untouched half and matches the expected composite for each precision mode.
- The production build, 674 unit checks, 12 serving checks, 62 WebGPU edge checks and seven PSP GPU cases passed. The PSP cases covered stencil masks, blend modes, framebuffer colors and render-target operations.
- The Chrome trial alternated the eligibility change off and on from the same arena save at 1920 × 1088 with xBRZ. The two controls presented 3.9 FPS at roughly 13% guest speed. The two native runs presented 59.9 FPS at 100% guest speed with zero destination copies.
- The production build restored each title's slot 5 and ran twelve seconds of movement and attacks. Falcon versus Ayame in the ruins reached 59.9 FPS and 100.0% guest speed. Falcon versus Gunrock reached 58.4 FPS and 99.7% guest speed. The collection ISO moved from `5. slow` to `ingame`. The checks cover two arenas and save-state restores. Other arenas and in-game saves still need verification.

## Execution metadata

- Date — 2026-12-27
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
