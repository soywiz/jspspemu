# Hide mobile touch controls during physical input

## Problem and change

The virtual PSP controls stayed visible when playing with a gamepad or keyboard on a phone or tablet. On Android and iOS, including iPads that use a desktop user agent, a new gamepad button press or a key press outside an editing field now hides them. This clears held virtual inputs and releases the space used by the controls in portrait orientation. A touch shows them again when the touch controls setting is enabled. Gamepad polling reuses the player's existing menu poll and tracks each button separately, so a held button does not immediately hide controls restored by touch. Analog movement does not switch input.

## Verification

The browser regression reproduced the visible overlay after a gamepad press on the previous build. The bundled Lights demo verified the fix in headless WebKit with iPhone and iPad profiles and in Chrome with an Android profile. Desktop Chrome kept the enabled overlay visible after physical input. The regression covers a held virtual button, mouse versus touch, a new gamepad press while another button remains held, keyboard input and the manual touch setting. The desktop-mode iPad profile needed an explicit multitouch value to reproduce the device's navigator properties. The test did not use physical phones or tablets.

The web build passed, along with all 1,797 unit tests and 14 local server tests.

## Execution metadata

- Date 2026-12-31
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
