# Sharing WebGPU palette conversions across tiles

## Problem

The [submission change](2026-12-23-jackass-clut-submissions.md) improved Jackass to 35.3 FPS but still produced 225 color lookup textures per frame. Tracking the palette object, CLUT mode and sampled rows showed that each of five bands needed only three distinct conversions. Every horizontal sprite repeated the same work across the full width of the band.

## Change and investigation

A pending 8888 color write now indexes its resident CLUT32 bands by immutable palette snapshot, row offset, sampled height, captured interval, CLUT mode and alpha interpretation. The write fixes the source snapshot and row stride. The fast path checks VRAM ownership before reuse. Only a single matching surface qualifies. The final reference releases the converted texture and removes its entry.

Caching purely by VRAM address could reuse pixels from a different frame. Caching by palette without the shift could return red for a green or blue draw. PPSSPP `ee224a78` uses both framebuffer format and palette state in `TextureCacheCommon.cpp`, and Jpcsp `00ac4d6d` considers the CLUT mode, shift and mask in `VideoEngine.java`.

## Verification

- The WebGPU regression failed before reuse. Identical queued lookups now share a reference. A different palette snapshot or bottom row gets a separate texture. All 4,096 pixels per channel match the CPU conversion for four shifts.
- Build, 654 unit tests, 12 player/server tests, 27 WebGPU restore tests and 19 PSP graphics cases passed.
- A 90-frame Chrome trace at 4× counted 20,250 requests and 1,350 actual conversions, or 15 per frame. The first six seconds of cold right tilt averaged 48.6 FPS. A 15-second replay reached the score report at 97.4% emulated speed. A second route averaged 57.8 FPS for 11.7 seconds while the player was still falling. Saving and loading slot 5 during the stunt yielded 60 FPS over another 7.2 seconds with working steering, timer, score multiplier and a zero ATRAC error.
- Moved Jackass to `ingame` and rechecked all 29 destinations. No game images remain in the untested, no-boot, load-error or in-game hang folders.

## Remaining risks

Performance during cold startup still varies. Further episodes and slower adapters have not been tested. The measurements cover gameplay in Pachinko Precipice, insufficient for a perfect rating.

## Execution metadata

- Date — 2026-12-23
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
