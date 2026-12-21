# Reach the corners of the PSP analog range with the touch stick

## Problem

The thumb position and the PSP axis values shared a circular limit. Pushing down and right gave (218, 218) instead of (255, 255), even far beyond the rim. Holding a control could also trigger selection on touch browsers.

## Change

Keep the visual thumb inside its circular base. Map radial travel to the dominant PSP axis and scale the other by the same factor. This preserves the direction, returns neutral at the center and allows a gentle walk before full throw. Keep WebKit selection and callouts off the buttons, including child elements. Cancel selection and context menus for button and pad targets only, so text fields retain editing commands.

## Verification

The browser regression failed before each fix and passed afterward at 390 × 844 and 844 × 390. It checks all four diagonals, thumb radius, partial travel, center, cancellation and editing exceptions. The build, 555 unit tests and seven web tests passed.

With Lights Sample running in Chromium, measured the actual shared input words sent to the CPU worker while holding Cross. Both orientations reached (255, 255), (255, 0), (0, 0) and (0, 255). Release restored (128, 128) and cleared the buttons. Holding L for 1.4 seconds left the control active with an empty text selection until release.

## Limits

The change is confined to the virtual stick. Game movement thresholds vary. No specific character or game was identified in the report.

## Prompts

> las diagonales del stick analógico no están llegando a +1,+1 y por lo tanto al usar stick analógico visual en diagonal el personaje anda en vez de correr

> también si mantengo pulsado sobre un botón se acaba seleccionando texto

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
