# Hide gameplay controls while a dialog is open

The game toolbar stayed visible and focusable over PSP dialogs. The player now hides the toolbar controls, touch controls and status toast while any player dialog is open. The pinned FPS indicator and active fast-forward indicator remain visible. Their state survives opening and closing a dialog. The savedata view reserves toolbar space when either active indicator would overlap the game screen.

## Verification

The new browser check failed on the previous stylesheet because the menu stayed visible over a PSP confirmation. It checks active and inactive indicators independently, keyboard focus exclusion, the native save-state picker and restoration after the last dialog closes. The check, PSP dialog navigation and keyboard layout passed in headless WebKit and Chromium at desktop, mobile portrait and mobile landscape viewport sizes, with both motion preferences.

The bundled Lights demo ran on WebGPU in both browsers. Opening and closing its actual save-state picker applied the same visibility rules with the FPS pin and fast-forward enabled and disabled. The web build, 1,785 unit tests and 14 web server tests passed. Mobile layouts ran on the Mac and did not measure physical iPhone rendering.

## Execution metadata

- Date 2026-12-31
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
