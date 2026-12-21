# Reserve native touch starts for the virtual pad

## Problem

The user reported an iPhone selection loupe when quickly tapping a virtual button twice. Disabling page zoom and cancelling selection or context menus did not reserve the initial native contact. The regression test exposed an uncancelled touchstart.

## Change

While the virtual controller is registered, cancel the native touchstart on its own surface with a non-passive listener. Pointer events continue to drive buttons and analog motion. Unregister the handler with the controller and leave launcher links, text entry and native scrolling alone.

## Verification

The previous browser test failed in portrait and landscape. It now covers the pad boundary and cleanup. WebGPU Lights Sample in mobile Chromium sent two Cross presses and releases while the diagonal stick stayed at (255, 255), then returned to (128, 128). Page scale stayed at one and no text was selected. The build, 555 unit tests and ten web tests passed.

## Limits

The simulator does not reliably reproduce the physical iPhone magnifier itself. A local fixture ran the actual touch contributor and counted cancelled native contacts while exercising the same Start button in iOS 26.5 Safari.

## Screenshots

The simulator input probe reports two downs and two releases on both builds. Both native gestures were cancelled after the fix. This measures event handling, not a capture of the transient system loupe.

![Before, iPhone Safari touch diagnostic](./images/2026-12-21-ios-pad-gestures/before.png)

![After, iPhone Safari touch diagnostic](./images/2026-12-21-ios-pad-gestures/after.png)

## Prompts

> si hago doble tap sobre un botón me sale como un zoom de iphone de donde he hecho el doble tap como para tener más precisión con selección; eso no debería salir

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
