# Give Close game an exit symbol

## Problem

The square beside Close game looked like a controller button or a stop control.

## Change

Replaced it with a stroked doorway and outward arrow in the same grid as the other launcher icons. Resume retains the play triangle. Closing still requires confirmation.

## Verification

The close-row markup check failed with the old symbol, then passed. In Chrome, opened the bundled cube ISO, returned to the launcher with Escape and selected Close with Down. The row stayed selected and the page reported no errors. No changes to game execution or input bindings.

## Screenshots

The same selected row at 1049 × 816. The waves are animated independently.

![Before, Close game in the Games menu](./images/2026-12-21-exit-game-icon/before.png)

![After, Close game in the Games menu](./images/2026-12-21-exit-game-icon/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

> el icono de cerrar juego actual no mola

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
