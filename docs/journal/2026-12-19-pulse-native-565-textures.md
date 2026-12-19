# Read compact RGB565 effects as wide RGBA rows without a download

## Problem

A 128-wide RGB565 effect at `0x04154000` fills part of two larger RGBA textures in WipEout Pulse. Each texture request forced the surviving surface back to RAM. Narrow depth decoding alone left this recurring readback.

## Change

The pack pass already produces native RGB565 words. Read four or eight vertical strips from those words with a pitch that skips the host padding, reconstructing a complete row of the wider texture. Materializing a texture for a save or debug capture packs the same values from expanded snapshot colors. Incomplete rows, unaligned data and groups larger than eight source rows retain the fallback.

## Verification and risks

The new unit test observed a download before this change. It now checks the copy origins, pitch and every materialized word against VRAM with no download during upload. Build, 300 unit tests and 11 selected PSP graphics tests passed. The third frame of the grid matched exactly.

Holding accelerate from the clean grid at 2×, samples between 71 and 80 guest seconds averaged 18.9 FPS before and 22.2 FPS after, with a second run at 22.1 FPS. The recurring readback disappeared. Occasional downloads still occur on target resizing. These are short, instrumented runs, and the timing of collisions varies. A later turn still scrambled the HUD with and without this change.

## Execution metadata

- Date: 2026-12-19
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
