# Complete echochrome solo A1 and read the record on a fresh boot

## Problem

The [scaled line check](2026-12-20-echochrome-centered-lines.md) covered free play and a camera rotation. It left actual puzzle completion and saved times unverified.

## Verification

Ran the European beta UCET01065 at 4× with both Chrome workers. In the Spanish workshop, selected A1 in solo mode. Rotated until the hole lined up with the lower landing, collected both echoes and lined up the top platform with the stairs. Several angles made the edges appear to touch but sent the figure back down the stairs. A small horizontal correction completed the crossing and started the replay. The gallery recorded 3:57.6.

The moving figure and the stair outlines remained visible at 1920 × 1088. Measured 125 presentations in 4.202 seconds, 251 vblanks in 4.201 seconds and sound on two channels. Starting a new page without probes read the 1,327,360-byte DATA.BIN. After leaving free play D6, A1 still showed 3:57.6. A separate slot 4 load restored the two cleared echoes and allowed camera rotation during the return path.

Moved the beta from ingame to perfect for the tested sections. Opening the gallery briefly showed 26 FPS while loading thumbnails. The editor, imported puzzles and later courses were outside this check.

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
