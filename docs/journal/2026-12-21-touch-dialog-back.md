# Go back by tapping outside a launcher dialog

## Problem

After Games → Install game → Install from URL, tapping above the panel left both dialogs open. Chromium sent the tap to the dialog itself, which is also the target for taps on its internal padding. The nested dialog regression failed before this change.

## Change

Check the touch origin and final click against the dialog bounds. Cancelled gestures, drags and mouse clicks leave the dialog alone. Activate the existing form's Back or Cancel button after the tap, preserving disabled states, focus restoration, parent navigation in the Memory Stick browser and the cancellation of transfers. PSP game dialogs remain under the control of the emulated system.

## Verification

The build, 555 unit tests and 11 web tests passed. Browser checks ran at widths 390, 844 and 1280 with both motion preferences. Real Chromium touch events closed only the URL dialog, then the Install dialog on a second tap. A Safari tap on the iPhone 17 Pro simulator also returned from Install to Games.

## Limits

The simulator check used the touch interface in Safari. The automated tests also cover internal padding, an outward swipe, mouse input and disabled Back.

## Screenshots

Spanish launcher at 390 × 844 after the same tap at (20, 99) above Install from URL. The parent stays open after returning from the URL field.

![Before, nested install dialog after one outside tap](./images/2026-12-21-touch-dialog-back/before.png)

![After, nested install dialog after one outside tap](./images/2026-12-21-touch-dialog-back/after.png)

## Prompts

> en modo táctil, los modales que salen con botón de volver, si pulsamos fuera del modal, debería ser lo mismo que pulsar sobre volver (cerrar modal)

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
