# Avoid VRAM readbacks for unused atlas rows

## Problem

Sword Art Online Infinity Moment reached the opening duel after creating new data on a clean Memory Stick. The tutorial ran at 17 FPS. The 384-pixel-stride CLUT4 font at 0x041eb000 declares 512 rows. The last 64 alias another framebuffer across the eDRAM boundary. Even glyphs near the top forced pending GPU writes into RAM.

## Investigation and change

Limiting the glow passes alone left the font reads intact. A remembered high-water mark could hide later glyph updates, as documented in [PPSSPP's texture cache](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/GPU/Common/TextureCacheCommon.cpp#L425-L437). Fast mode now rechecks every upright 1:1 through sprite on every draw. Read all complete tiles before the mirror if all endpoints, including a filter margin, stay inside them. Fall back to the full extent for other mappings and in Accurate mode.

## Verification

- Before the change the regression read 98,304 bytes instead of 86,016. It also checks the mirrored sentinel for a subsequent high glyph, edge filtering, wrap and Accurate mode.
- 371/371 unit tests, build and 7/7 GPU cases covering CLUT, exact textures and 16-bit formats passed.
- In Chrome, worker instrumentation went from 238 downloads over 34 frames to 172 over 43 frames. Uninstrumented HUD samples went from 17 to 22 FPS. Projected glow passes still cause readbacks. Later battles and other atlases remain unverified.
- Separately, Tales of Phantasia Cross Edition reached name entry and the first dialogue with Tristan via New Game on an empty stick. Moved it from load error to ingame.

## Screenshots

Chrome, Fast at 2×, slot 1, same camera about 4.8 seconds after load. The prompt animates between captures. The text and character edges should stay intact.

![Before, Sword Art Online first battle and tutorial dialogue](./images/2026-12-20-atlas-vram-boundary/before.png)

![After, the same Sword Art Online battle and tutorial dialogue](./images/2026-12-20-atlas-vram-boundary/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-20
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
