# Animate native PSP dialog navigation

## Problem

The memory stick selector changed top and height immediately. The selected artwork appeared to jump, especially while reversing direction with the D-pad.

## Change

The save list now slides the thumbnails and scales the active preview in one transform. One extra item on either side moves into the clipped strip. A brief highlight crosses the incoming icon, and details slide in from the direction of travel. Selection and focus still update synchronously. A new move interrupts the previous animation. The details reset their scroll position when changing slots.

Messages, confirmation panels and the keyboard ease in with their controls. Focused choices and keys lift slightly. All motion respects reduced-motion preferences. Closing still releases the game input immediately.

## Verification

The new browser test failed before the change because the incoming icon had no transition. It passed in headless Chrome under both motion settings, including an intermediate position, rapid reversal, boundary handling, selection during animation and a second confirmation. A simulated gamepad moved from slot two to three and back, then selected slot two on Cross release. The WebGPU NeHe 06 demo ran at 60 FPS. The build, 445 unit tests and server check passed.

To repeat the DOM checks, bundle `test/systemDialogs.browser.ts` with esbuild using `--bundle --platform=browser --global-name=DialogTest`. Load that script in place of app.js on the built player HTML and evaluate `await DialogTest.checkDialogs()` with each motion setting. Physical gamepads and mobile browsers were not tested.

## Screenshots

Same five-entry test list with Tales of Phantasia previews. Both captures are 40 ms into the Down action from the second slot to the third. Previously the view already showed the final position. The new capture shows the incoming artwork moving up and enlarging.

![Before, PSP load picker changing to the third test slot](./images/2026-12-20-psp-dialog-motion/before.png)

![After, PSP load picker changing to the third test slot](./images/2026-12-20-psp-dialog-motion/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

> el selector de saves, no hace animación al moverse entre arriba y abajo. Haz animaciones molonas para los diálogos nativos emulados

## Execution metadata

- Date — 2026-12-20
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
