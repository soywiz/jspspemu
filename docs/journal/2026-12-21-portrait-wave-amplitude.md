# Reduce the vertical reach of the launcher ribbons in portrait

## Problem

The 1600 × 900 SVG stretched to the full height of a portrait phone. At 390 × 844 the main curve passed through all three game actions. The earlier motion checks sampled the local SVG path, so they could not detect this stretch.

## Change

In portrait the ribbon viewport is 90% of the screen width, anchored around the existing rest line at 490/900 of the wallpaper. At 390 × 844 this scales the amplitude by 351/844, a reduction of 58%. The paths, periods, crossings, separate round lights and landscape layout stay the same.

## Verification

- The new screen-space test failed on the original portrait layout and passed in landscape. The updated launcher passed in Chrome at 390 × 844, 402 × 874, 768 × 1024, 844 × 390 and 1366 × 768 with motion enabled and reduced.
- Rotating a touch viewport from portrait to landscape and back gave heights of 351, 390 and 351 CSS pixels. The rest line returned to y = 459.5.
- Changing just the hash in an already open launcher left the menu on screen. Loading the Lights link in a fresh document started both workers at 60 FPS. The waves paused during play and resumed at the reduced height on return.
- Build, 560 unit tests and 11 server tests passed. These checks used Chrome emulation. Physical iPhone rendering remains unverified.

## Screenshots

Spanish Games menu at 390 × 844, paused at 0 seconds. The wall clock differs.

![Before, portrait Games menu at the start of the wave](./images/2026-12-21-portrait-wave-amplitude/before.png)

![After, portrait Games menu at the start of the wave](./images/2026-12-21-portrait-wave-amplitude/after.png)

Same settings at 5 seconds, when the main bend is inverted.

![Before, portrait Games menu at the opposite bend](./images/2026-12-21-portrait-wave-amplitude/half-before.png)

![After, portrait Games menu at the opposite bend](./images/2026-12-21-portrait-wave-amplitude/half-after.png)

## Prompts

> en el menú principal la amplitud de la onda en portrait mode es demasiado alta

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
