# Show an installed game's PSP preview on selection

## Problem

The launcher showed the small static icon and title even when an installed game supplied artwork, music and an animated icon.

## Change

Share bounded resource reads across PBP, ZIP homebrew, ISO, CSO and CHD. Keep the library index small. After a selection settles for 240 ms, read PIC1, PIC0, ICON1.PMF and SND0.AT3 on demand. Reuse the PSMF and OpenH264 decoder, and the ATRAC3 and ATRAC3plus decoders. Switching rows, hiding the page, opening a dialog or starting a game cancels the preview. Menu sounds and reduced motion control playback.

## Investigation notes

PPSSPP's UI/GameInfoCache.cpp at cde820ca0632f70551369189e8f29146da5858c1 loads those optional assets from both PBP and PSP_GAME. The initial centered crop cut off the right side of the Liberty City logo. Aligning the artwork to the right in landscape preserved the lettering.

## Verification

The build, 522 unit tests and four server checks passed. Extended the Cave Story test to bound the last read at the executable offset and reject an oversized overlay without losing the background. In an isolated Chrome profile, installed Liberty City Stories and reloaded. Keyboard selection drew 48 frames and started a 10.96 s audio buffer. Switching tabs removed the art and canvas and the frame counter stopped. Mouse hover restarted playback. Cave Story loaded both PNGs without creating media players. Neither page reported script errors.

## Limits

Only one selection is retained. Sound requires a browser audio session and is limited to 44.1 kHz clips of up to a minute. Optional media that exceed the size caps leave the static row usable.

## Screenshots

The same installed ISO selected after reload in Chrome at 1049 × 816. The background and animated icon now come from the disc.

![Before, Liberty City preview in the launcher](./images/2026-12-21-installed-game-previews/before.png)

![After, Liberty City preview in the launcher](./images/2026-12-21-installed-game-previews/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

> al ponerte encima de un juego haz que salga el picture grandote de fondo no? y el resto de cosas qeu suelan salir del pbp

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
