# Animate the savedata highlight and keep player controls accessible

## Problem

The savedata sheen ran once and left a bright diagonal stripe visible after the animation. PSP dialogs also used the browser modal layer. Their backdrop covered the player controls and made the menu, pause and emulator state controls unreachable.

## Change

The slot border and halo transition when the selection changes. A translucent sheen sweeps across the selected slot, fades after each pass and follows the browser's reduced-motion preference. The slot outline remains visible with reduced motion.

The PSP dialog is positioned inside the game screen. The player toolbar and its native dialogs sit above it. Opening the player menu pauses the game and removes the PSP dialog from the input order while preserving its pending request and selection. Resuming restores focus to the previous PSP control. Gamepad polling discards edges while the player overlay owns input and refreshes the button state when focus returns.

## Verification

- The previous build failed the browser regression because the PSP dialog was modal. After its old animation stopped, the selected slot's sheen still had opacity 1 with no transform. In Chrome the updated sheen moved across the thumbnail, faded to zero between passes and stayed disabled with reduced motion.
- In WebGPU-enabled Chrome, a PSP test ELF opened a ten-slot selector through `sceUtilitySavedata`. The real player menu paused and resumed with unchanged selection and focus. The state overlay and F2 saved during the active PSP dialog. Quick load restored the game to an open picker. The same browser ran the bundled Sprite Sample and the dialog and keyboard regression fixture.
- A simulated browser gamepad opened the player menu from the PSP picker and resumed with Cross. Circle closed the emulator state overlay. Neither release was also applied to the picker, which accepted the next directional input.
- WebKit exercised the moving highlight, the menu and return focus, quick save and reduced motion with the same PSP program.
- The production build and all 1,579 unit tests and 14 local server tests passed.

Both captures show the second empty slot in the same PSP program with a 1280 × 720 viewport and the player toolbar awake. The updated capture is between sweeps.

![Previous picker with the stationary stripe and the covered toolbar](images/2026-12-30-savedata-highlight-and-player-overlay/before.png)

![Updated picker with the soft outline and the player toolbar above it](images/2026-12-30-savedata-highlight-and-player-overlay/after.png)

## Execution metadata

- Date `2026-12-30`
- Provider `OpenAI`
- Model `Unavailable (not exposed by runtime)`
