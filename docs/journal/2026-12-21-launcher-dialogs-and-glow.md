# Integrate the launcher dialogs and clear the disc glow

## Problem and change

A floating panel placed Confirm and Back on different lines and emphasized the destructive action even with focus on the other button. Use a horizontal translucent band, a single focus highlight and equally sized adjacent actions. Focus Cancel initially and associate the prompt with its description. Keep the underlying installer hidden while the URL prompt is active. The developer panel and in-game PSP utility dialogs retain their own styles.

The disc shadow extended outside the Games scrollport. Give the scrollport extra space to the left and above, compensating with padding so the actual icons stay aligned.

## Verification

Compared 1049 × 816 Chrome captures before and after the change. Exercised the two confirmation paths, keyboard selection between install sources, URL progress and launch to Cube sample at 60 FPS. Geometry and focus assertions passed in desktop, portrait and landscape layouts, with reduced motion checked separately. The build, 522 unit tests and four server tests passed. Physical screen readers were not tested.

## Screenshots

Open the menu during Lights sample, move down to Close and activate. The background waves and clock differ in timing.

![Before, closing Lights sample](./images/2026-12-21-launcher-dialogs-and-glow/before.png)

![After, closing Lights sample](./images/2026-12-21-launcher-dialogs-and-glow/after.png)

Press Down and confirm on Games to select the install source.

![Before, install-dialog](./images/2026-12-21-launcher-dialogs-and-glow/install-dialog-before.png)

![After, install-dialog](./images/2026-12-21-launcher-dialogs-and-glow/install-dialog-after.png)

Load game selected on first opening the launcher. Inspect the left edge of the disc.

![Before, glow](./images/2026-12-21-launcher-dialogs-and-glow/glow-before.png)

![After, glow](./images/2026-12-21-launcher-dialogs-and-glow/glow-after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

> los modales que sale npor ejemplo para instalar juego son un poco intrusivos en cuanto al estilo del sistema operativo

> el glow del disco sale cortado cuand oestá la opció nseleccionada

> otro modal veo y poco accesible

> feo*

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
