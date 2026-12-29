# Show the complete Driver 76 profile keyboard

## Problem

The European release opens the PSP keyboard with both visibility words set to one and input type 13. The emulator interpreted the first word as a mask and displayed a profile name with bullets. The generic dialog button size also forced the ten keyboard columns to exceed the dialog width. The right edge of J was 84 CSS pixels outside a 1,433-pixel-wide dialog.

## Change

Honor the visible-text flag when both visibility words are set. Jpcsp names the word at offset 24 `showInputText`. The current PSP SDK and PPSSPP describe its offset without specifying its behavior. This is a compatibility rule for the observed field combination. The test case with the hide word alone continues to select the masked browser input. [Jpcsp OSK field layout](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/HLE/kernel/types/SceUtilityOskParams.java#L45) · [PSPSDK OSK field documentation](https://pspdev.github.io/pspsdk/struct__SceUtilityOskData.html) · [PPSSPP OSK field layout](https://github.com/hrydgard/ppsspp/blob/facf1f401c5fe1cf56c66463352c80ec1f2f7419/Core/Dialog/PSPOskDialog.h#L110)

Size the keyboard with ten shrinkable columns and apply its own key dimensions ahead of the generic dialog styles. The test presses J and submits the result. The input field also respects the available width.

## Verification

The HLE regression failed with a masked input before the change and passed after it. The browser layout regression failed on the previous stylesheet and passed at desktop width and at 390 and 320 CSS pixels. In a separate muted headless Chrome run, Driver 76 used a fresh Memory Stick. Selecting Create Profile opened a plain-text field. Clicking J after typing H produced `HJ`, which the game accepted. The last column stayed within the dialog.

Both images show the same profile dialog and entered value, with J focused.

![Driver 76 profile name masked and the last column clipped](images/2026-12-29-driver-76-profile-keyboard/before.png)

![Driver 76 profile name visible with the last column in reach](images/2026-12-29-driver-76-profile-keyboard/after.png)

## Execution metadata

- Date `2026-12-29`
- Provider OpenAI
- Model `Unavailable (not exposed by runtime)`
