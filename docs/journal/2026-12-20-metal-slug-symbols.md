# Restore button symbols in the Metal Slug Anthology menu

## Problem

The bottom line of the European game selector showed three tiny white squares. The GE was drawing one precomposed text texture. The game asked sceLibFont for U+2573, U+25C0 and U+25B6. The bundled Sazanami Gothic jpn0.pgf has three separate entries with useful metrics but identical solid 5 × 5 bitmaps. U+25CB already contains the correct circle.

Both [PPSSPP](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/Core/Font/PGF.cpp#L702-L715) and [Jpcsp](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/HLE/kernel/types/SceFontInfo.java#L537-L546) try an alternate character when lookup fails. These lookups succeed. Comparing the same code points in PPSSPP's font confirmed that the bitmap data differs.

## Change

Only replace the matching placeholder in the system Japanese font. Reuse its multiplication sign and transpose its up and down triangles by swapping the PGF decoding direction. Preserve the requested glyph's advance and metrics. Check bitmap length before reusing a cached guest allocation from an older state. No font files changed.

## Verification

Loaded slot 2 at 2×, entered Single Player Game and backed out. Both captures are frame 270 in the same selector. The preview and helicopter animate independently of the prompt.

| Before | After |
| --- | --- |
| ![Tiny squares beside Enter and Mode Select](images/2026-12-20-metal-slug-symbols/before.png) | ![Cross beside Enter and left and right triangles beside Mode Select](images/2026-12-20-metal-slug-symbols/after.png) |

Both new tests failed on the original bitmaps. They verify the cross, all four filled and outlined triangle orientations, the unchanged circle and a custom font. The build, 346 unit tests, server check and 21 PSP font cases passed.

## Limits

These are approximations using the bundled font's shapes. Text the game already rendered into a saved texture stays unchanged until the menu redraws it. Entering and backing out of the submenu refreshed the old slot.

## Execution metadata

- Date: 2026-12-20
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
