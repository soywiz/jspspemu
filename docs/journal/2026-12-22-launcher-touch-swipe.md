# Switch launcher sections with a horizontal swipe

## Problem

The launcher supported direct taps and directional commands. A horizontal drag over an entry left the current section unchanged.

## Change

The launcher accepts one primary touch moving at least 44 CSS pixels horizontally with a horizontal distance at least 1.5 times the vertical distance. It sends a single existing left or right command on release. This retains selection, sound, transitions and wraparound. Nested lists keep native vertical panning. Cancelled gestures, text fields, dialogs and the hidden launcher cannot change sections.

## Verification

The new browser check failed on the old launcher at the first swipe. It passes with the change, along with the launcher and backdrop checks. In Chrome with an emulated 390 × 664 touch viewport I dragged left over Install, scrolled the demo list vertically by 152.5 pixels, swiped to Settings and swiped back over Dropbox. No dialog opened. A fresh launch of Lights showed the rendered scene at 60 FPS with both workers, and Escape returned to the menu. The build, 576 unit tests and 11 server checks passed with the current working tree.

## Limits

Chrome device emulation cannot exercise system gestures near the physical edges of an iPhone.

## Screenshots

The same 120 pixel leftward swipe over Install leaves Games visible on the earlier build and selects Demos on the updated build.

![Before, launcher after swiping left over Install](./images/2026-12-22-launcher-touch-swipe/before.png)

![After, launcher after swiping left over Install](./images/2026-12-22-launcher-touch-swipe/after.png)

## Prompts

> haz que swipe de izquierda / derecha cambie entre seccione en el menú principal

## Execution metadata

- Date — 2026-12-22
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
