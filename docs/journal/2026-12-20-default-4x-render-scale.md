# Start the browser player at 4× resolution

## Change

The WebGPU canvas in dist/index.html starts at 1920×1088, four times the PSP display dimensions. Both the worker and main-thread drivers read these initial dimensions. The renderer still allocates a 512-pixel pitch per unit of scale and crops the padding. Software display, guest memory, CSS size and developer controls are unchanged. The selector still applies to the running session. A fresh page uses the new default.

## Verification

- The new player test reported 960×544 before the markup change. Build, 453 unit checks and both player/server checks passed afterward.
- In a clean browser context with both workers, the developer panel started closed. Opening it showed 4×. Selecting 1×, 2×, 3× and 4× changed the backing surface from 512×272 through 2048×1088. The software canvas stayed at 480×272.
- NeHe 02 provided a fixed comparison. Its low presentation count on both builds made it unsuitable as a speed check. The rotating NeHe 06 cube showed 60 FPS at startup and after cycling all four scales.

## Remaining risk

The new default quadruples the render pixel count compared with 2×. Games with expensive feedback effects may need a lower scale on slower GPUs.

## Screenshots

NeHe 02 at the same browser viewport, after choosing it from the bundled demo list. Only the default render scale changed between the two captures.

![Before, NeHe 02 triangle and square](./images/2026-12-20-default-4x-render-scale/before.png)

![After, NeHe 02 triangle and square](./images/2026-12-20-default-4x-render-scale/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

> haz que el emulador tenga una escala de 4x por defecto

## Execution metadata

- Date — 2026-12-20
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
