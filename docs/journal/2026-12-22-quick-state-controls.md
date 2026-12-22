# Save and load the selected slot from the player bar

## Problem

The only pointer route to a save or restore went through the slot dialog. A shortcut also needs to show which slot will be overwritten and prevent loading from an empty one.

## Change

The player bar now groups the slot picker and its current number with a disk and a restore icon. Both actions use the existing F2/F3 state handler and the same slot and busy checks as the dialog. The accessible names include the selected slot in the active language. The group disappears with the rest of the bar in landscape. The idle rule had higher specificity than the portrait touch override, so visible buttons could pass a touch to the canvas. Reduced its specificity and checked hit testing in the browser.

## Verification

The new check in test/console.browser.ts failed on the old build because the buttons were missing. With Lights on an empty test Memory Stick in Chrome, a save to slot 4 enabled load, switching to slot 3 disabled it, and returning to slot 4 restored the state. No picker opened during either operation. Checked 320 × 600, 390 × 844 and 844 × 390, including touch taps. One landscape attempt returned the previous status after a late tap. Repeating with a freshly revealed bar confirmed pointer and click delivery to both buttons. Build, 602 unit tests and 11 web server checks passed. Physical iOS tap handling remains unverified.

## Screenshots

Coded Arms Contagion, mission 0 after the rifle exercise. Same slot 1 checkpoint and 4× rendering with the bar revealed.

![Before, player bar with the weapon selection tutorial open](./images/2026-12-22-quick-state-controls/before.png)

![After, player bar with the weapon selection tutorial open](./images/2026-12-22-quick-state-controls/after.png)

## Execution metadata

- Date — 2026-12-22
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
