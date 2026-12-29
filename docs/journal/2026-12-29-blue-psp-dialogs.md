# Give PSP system dialogs a blue palette

## Change

Use deep blue panels, cyan focus highlights and softer borders for PSP prompts, the keyboard and savedata screens. On open, the surface and backdrop fade in while the content moves into place. The transitions follow the browser’s reduced-motion preference.

## Verification

Muted headless Chrome with Apple WebGPU ran the system dialog tests over the bundled cube demo. The new surface animation check failed with the previous stylesheet. The revised player passed with motion enabled and with reduced motion, including desktop and 390- and 320-pixel touch viewports. Save selection, focus and keyboard actions were exercised in the same run.

The captures show the same savedata test entry after its opening motion has finished.

![PSP savedata dialog with the previous gray palette](images/2026-12-29-blue-psp-dialogs/before.png)

![PSP savedata dialog with the blue palette and cyan selection](images/2026-12-29-blue-psp-dialogs/after.png)

## Execution metadata

- Date `2026-12-29`
- Provider OpenAI
- Model `Unavailable (not exposed by runtime)`
