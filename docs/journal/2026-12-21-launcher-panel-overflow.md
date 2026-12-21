# Keep the wallpaper in place when opening Settings

## Problem

The Settings panel entered 38 pixels from the right with only an 18-pixel gutter. In a 390-pixel viewport, the player briefly had a scroll width of 410. Revealing the incoming section 16 ms into the animation scrolled the player by 11 pixels and exposed a black strip. Safari tab playback alone did not reliably catch this short-lived frame.

## Change

Clamp the horizontal entrance distance to the launcher gutter and clip painting at the wallpaper boundary without creating another scroll container. Sections retain vertical scrolling, focus and their appearance animation.

## Verification

The new browser regression failed in portrait before the change. The same reveal now keeps the width at 390 and the scroll offset at zero. Browser launcher checks passed at 390 × 844, 844 × 390 and 1280 × 800. The build, 555 unit tests and eleven web tests passed.

## Limits

The deterministic test models the focus reveal with scrollIntoView during the transition. Physical device timing may differ.

## Screenshots

Settings in a 390 × 844 phone viewport at 16 ms into the entrance. The independent underline and wallpaper animations continue running.

![Before, right edge during panel focus](./images/2026-12-21-launcher-panel-overflow/before.png)

![After, right edge during panel focus](./images/2026-12-21-launcher-panel-overflow/after.png)

## Prompts

> al pulsar en modo portrait en safari app instalada en configuración se desplaza todo a la izquierda unos píxeles y sale una franja negra a la derecha durante una fracción de segundo

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
