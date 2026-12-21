# Keep touch gestures at 1× and start mobile WebGPU at 2×

## Problem

The launcher accepted page magnification during play. A pinch in a 390 × 844 touch viewport raised the visual viewport scale to 1.75, leaving only 223 CSS pixels visible. The 4× canvas default also allocated 1920 × 1088 on phones.

## Change

Request a fixed page scale, keep panning for scrollable content, and handle Safari magnification gestures separately from game contacts. Touch text inputs retain a minimum font size of 16px. Portrait controls allow the top toolbar to clear the safe area.

Use the primary pointer type to default touch-first devices to 2× and desktops to 4×. Apply a valid stored choice to the GPU canvas before the driver or workers take ownership. Settings and developer tools now reflect that initial size. The native software buffer stays at 480 × 272.

## Verification

The new viewport test failed on the previous markup. The build, 555 unit tests and seven web tests passed after the change. Chromium touch emulation kept the full width through the same pinch and repeated taps. A one-finger drag scrolled the demo list, and Lights Sample registered Up and Cross together and released both in portrait and landscape at 2×. A manual 3× choice survived reload with a 1440-pixel canvas.

## Limits

The pointer heuristic treats a touch-first tablet as mobile. Page settings cannot override OS-level accessibility magnification. Physical iPhone gesture testing remains open.

## Screenshots

Games at 390 × 844 after the same 1.75× pinch centered at (190, 400). The wallpaper moves independently of the gesture.

![Before, launcher after a two-finger pinch](./images/2026-12-21-mobile-viewport-scale/before.png)

![After, launcher after a two-finger pinch](./images/2026-12-21-mobile-viewport-scale/after.png)

## Prompts

> quita también para que no se pueda hacer zoom sin querer haciendo pinching etc.

> no quiero hacer zoom al doble tap etc.

> que el viewport sea 1

> en móvil queremos que el escalado por defecto sea 2x en vez de 4x

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
