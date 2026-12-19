# Enable separate CPU and GE workers by default

## Problem

The browser player needed a URL parameter to use the verified split-worker renderer. Users needed a way to select the main-thread path from the same player.

## Change

The player now starts separate CPU and GE workers when the page is cross-origin isolated and the browser exposes the required APIs. The normal local server supplies the isolation headers. The development command `serve:isolated` remains an alias. Hosts without isolation use the main thread.

Developer tools shows the selected execution mode and saves the **Use workers when available** preference. Applying the change reloads the player explicitly so an active game can be saved first. The legacy renderer-only benchmark URL still works when workers are enabled. The existing controls for VFPU precision, native 16-bit blending, and lazy framebuffer readback remain available.

## Verification

- The Sprite Sample started at 60 FPS from the ordinary local URL with separate workers active. The developer panel showed fast VFPU, fast 16-bit blending, and lazy framebuffer readback enabled.
- Saved the demo in slot 1 with workers. Turned them off, applied the reload, and restored the same slot on the main thread. Turned them on again and restored the slot after reloading.
- Served the same build without isolation headers. The Sprite Sample reached 60 FPS on the main-thread path and the unavailable worker control explained its requirements.
- Opened Tekken Dark Resurrection without a `ge` parameter and restored the Arcade combat from its existing slot 4 at 2×. The default split-worker path averaged 59.84 FPS from seconds 8–40. It averaged 54.87 FPS over the first 16 seconds and 57.41 FPS over the 64-second recording that included the knockout.
- The build passed and 252 unit tests passed, including default selection, a saved preference overriding a legacy URL, and the fallback.

## Execution metadata

- Date: 2026-12-19
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)

## Prompts

1. `puedes habilitar las cosas que has ido añadiendo por defecto en vez de bajo feature flags? y quizá poderlas deshabilitar en el developer tools o similar?`
