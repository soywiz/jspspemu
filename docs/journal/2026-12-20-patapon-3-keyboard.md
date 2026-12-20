# Open the PSP keyboard and return the hero's name in Patapon 3

## Problem

The European release reached the title offline, both from a cold start and after restoring slot 2 during the opening movie. After the oath, declining the import from Patapon 2 led to a pulsing light. The screen still updated at 30 FPS. Restoring slot 3 reproduced 30 calls to `sceUtilityOskInitStart` per second. The stub rejected every valid keyboard request with `0x80110003`.

## Change

Implemented init, status, update and shutdown in `sceUtility`. The active dialog retains the guest structures and field index. Registered clock callbacks handle the opening and closing delays. The pending browser request lives outside the snapshot, so the first update after a restore can reopen it. The player reuses the system dialog and worker message channel for text entry. It supports typing, clickable keys, directional navigation, the selected confirm button and gamepad Start to submit.

The game's input and output share the same address. It requests uppercase letters and a six-character limit even though the buffer holds 1,024 UTF-16 units. Read the initial value first and leave room for the terminator. [PPSSPP](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/Core/Dialog/PSPOskDialog.cpp#L658-L689) supplied the capacity and write boundaries. [Jpcsp](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/HLE/modules/sceUtility.java#L2047-L2065) handles successive fields and distinguishes cancellation from confirmation. PPSSPP's native keyboard leaves cancellation semantics open.

## Verification

Both screenshots use the same local slot 3 and 2× renderer. The light animates while waiting. The second capture follows entering the name, before submitting it.

| Before | After |
| --- | --- |
| ![The light pulses while the keyboard request fails repeatedly](images/2026-12-20-patapon-3-keyboard/before.png) | ![The PSP keyboard shows the six uppercase letters accepted by the field](images/2026-12-20-patapon-3-keyboard/after.png) |

Typed S and D, selected B with the arrow keys and Enter, and cancelled with Escape. Patapon reported the minimum name length and reopened the keyboard. In a separate restore the game echoed PATAPO. Chose the spear hero and confirmed YARIDA. The loading screen briefly dropped to 6 FPS. Restored slot 5 in the rainy tutorial, played Circle beats about 500 ms apart and saw the hero revive at 30 FPS. Moved the disc from `0. no-boot` to `ingame`.

Three tests first failed on the stub. Added a fourth for a pending keyboard round trip. The build, 341 unit tests, server check and five PSP utility dialog tests passed. The bundled cube ISO ran at 60 FPS.

## Limits

The overlay provides a single line per field and Latin virtual keys. Other character sets rely on host text input. Japanese conversion, full-width and language-specific keyboard layouts, physical gamepad hardware and later missions remain unverified. A saved open dialog starts again with the guest's initial text. Unsubmitted edits are local to the browser.

## Execution metadata

- Date: 2026-12-20
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
