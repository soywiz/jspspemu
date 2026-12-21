# Add experimental frame interpolation to the WebGPU player

## Problem

PSP games often present a new image every other display interval. We have no reliable motion vectors for the complete scene. A simple blend would double moving edges.

## Change

The independent 2× setting defaults to off. [FrameInterpolator](../../src/core/gpu/webgpu/interpolation.ts) searches for matching blocks in two GPU snapshots at a fixed PSP-relative scale. It samples both images along the estimated motion and falls back to the current image for weak matches. FXAA and FSR can operate on either result.

Two successive frame intervals of 24–45 ms trigger a midpoint. The current frame follows half an interval later. Faster games, long gaps, resets and settings changes interrupt that sequence. No generated image enters PSP memory. The HUD separates emulator frames from additional submissions. Neither value measures physical monitor refreshes.

## Verification and limits

The build, 535 unit tests, four server checks and two Deno WebGPU cases passed. A moving gray ramp with values 100 and 80 produced a midpoint of 90 within one unit. An abrupt black-to-white region used the latest image. Reset canceled the delayed presentation. In Chrome, Dissidia's title screen reported 30 guest FPS plus 30 interpolated. The separate 4K run with FSR and FXAA reported 27–30 extra submissions in two one-second windows. Restoring slot 4 during a slow fight dropped below the interpolation range.

The algorithm adds roughly half a frame of delay at steady cadence. Motion outside its search range, occlusions, HUD boundaries and camera cuts may produce artifacts. The software display remains independent.

## Screenshots

Same Dissidia title screen in Chrome at 4×. The two images are roughly three seconds apart. The counter shows the extra submissions. Still captures cannot show motion smoothness.

![Before, Dissidia frame counters](./images/2026-12-21-webgpu-frame-interpolation/before.png)

![After, Dissidia frame counters](./images/2026-12-21-webgpu-frame-interpolation/after.png)

## Prompts

> y hay cosas para interpolar fotogramas?

> podemos añadir estas cosas deshabilitadas por defecto pero que se puedan togglear

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
