# Fit Latin text to the bundled Japanese font in Assassin's Creed: Bloodlines

## Problem

The Spanish notices had letter collisions, gaps inside words and solid squares after Memory Stick. A trace showed one call to `sceFontOpen` with index 0 and mode 0. All 84 initial lookups used `jpn0.pgf`. The game did not ask for font matching. The bundled Sazanami Gothic file gives the lowercase i a left offset of 4 and a bitmap width of 2 but only 4.875 pixels of advance. The trademark glyph is a 5 × 5 placeholder.

## Investigation and change

[PPSSPP's PGF reader](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/Core/Font/PGF.cpp#L406-L425) reports bitmap offsets separately from pen advance. Its current Japanese font has a different name and different bitmaps. [Jpcsp's fallback](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/HLE/kernel/types/SceFontInfo.java#L537-L546) for a missing character cannot help with a valid placeholder.

Centering on the advance alone left gaps and let wide punctuation extend into the next cell. Stretching all Latin glyphs to the ink box thickened strokes and changed the H allocation from 126 to 182 bytes in `font/fonttest`. The final approach centers the native bitmap in the proportional ink box and only reduces overwide bitmaps. Decode the original RLE rows first, then interpolate horizontal coverage. Supply a small trademark bitmap for the matching placeholder. Keep advances, shadows, raw PGF files, user fonts and other system faces unchanged. No game ID check.

## Verification

- Both regressions failed before the change. The final build, 411 unit tests, server check and 21 PSP font cases passed without changing the reference output.
- Booted the European release in isolated Chrome with WebGPU. Declined installation and saving, started a new session and entered the Animus tutorial. Walking and running advanced the instructions. Eleven one-second HUD readings showed 29–30 fps.
- This remains a substitute font. Vertical metrics and the shape of the glyphs can differ from firmware. A full playthrough and audio review are pending.

## Screenshots

The same Spanish installation prompt with No highlighted. Compare the spacing in «juego» and «instalar» and the trademark after Memory Stick.

![Before, Bloodlines Spanish installation prompt](./images/2026-12-20-assassins-creed-font/before.png)

![After, Bloodlines Spanish installation prompt](./images/2026-12-20-assassins-creed-font/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-20
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
