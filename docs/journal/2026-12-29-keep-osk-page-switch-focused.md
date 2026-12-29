# Keep the PSP keyboard page switch selected

## Change

When activating the page switch rebuilds the keyboard, focus its replacement button without scrolling the dialog. Successive confirmations can now cycle through uppercase, lowercase and numbers while preserving the input text.

## Verification

The browser regression failed on the previous build and passed after the change. It pressed Enter three times to complete a cycle and checked the selected button and the entered text. A separate headless Chrome run completed the same cycle with simulated gamepad confirmations over the bundled cube demo on Apple WebGPU. The build, savedata dialog checks and keyboard layout check passed.

Both captures show the same lowercase page immediately after confirming the `abc` switch.

![The previous keyboard focuses the first letter after a page change](images/2026-12-29-keep-osk-page-switch-focused/before.png)

![The keyboard keeps focus on the page switch after a page change](images/2026-12-29-keep-osk-page-switch-focused/after.png)

## Execution metadata

- Date `2026-12-29`
- Provider OpenAI
- Model `Unavailable (not exposed by runtime)`
