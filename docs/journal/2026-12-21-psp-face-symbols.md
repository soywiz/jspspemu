# Center PSP button marks across the player

## Problem

The launcher used a multiplication sign for Cross and a different font glyph for Circle. In the 3× capture the Cross was about 26 pixels wide and sat lower than the 42-pixel Circle. The touch pad mixed font glyphs and clipped polygons, and the emulated dialogs rebuilt their hints as text.

## Change

Define four reusable SVG symbols on a 32-unit square with a common 2.4-unit stroke. Cross uses flat diagonal ends. Its outer span matches the circle diameter including the stroke. Use these marks in the launcher legend, touch buttons, controls reference and system dialogs. Swap the two dialog references with the game's confirm setting. The visible labels still follow the language, and the enclosing controls retain their pointer targets.

## Verification and limits

The original markup failed all three new symbol checks. A first dialog recheck was still injecting the test bundle containing the old renderer. Rebuilding the browser tests showed the same centered symbols in the save picker. Checked the symbol bounds, input mapping, multi-touch and reversed dialog confirmation in Chrome at 1366 × 768, 390 × 844, 844 × 390 and desktop reduced motion. Build, 528 unit tests and four server checks passed. In a separate landscape touch context, Cube ran at 60 FPS. Tapped Cross, opened the launcher and resumed with the footer action. Physical touchscreen devices remain untested.

## Screenshots

Spanish Games footer in Chrome at 1250 × 768 with device scale 3, 3.6 seconds into the background animation.

![Before, Cross and Circle in the launcher legend](./images/2026-12-21-psp-face-symbols/before.png)

![After, Cross and Circle in the launcher legend](./images/2026-12-21-psp-face-symbols/after.png)

Same viewport, with touch controls visible and no fingers held.

![Before, PSP touch buttons](./images/2026-12-21-psp-face-symbols/touch-before.png)

![After, PSP touch buttons](./images/2026-12-21-psp-face-symbols/touch-after.png)

Spanish save picker at the same viewport, captured at CSS scale.

![Before, save picker hints](./images/2026-12-21-psp-face-symbols/picker-before.png)

![After, save picker hints](./images/2026-12-21-psp-face-symbols/picker-after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

> la x no está centrada ni es del tamaño del círculo. Haz que los iconos de los botones de la psp sean consistentes con la psp original

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
