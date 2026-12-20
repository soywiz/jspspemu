# Avoid a depth read beyond the final downsample tap

## Problem

The Sword Art Online skill panel still read 2,048 bytes beyond the 272-row color surface every other frame. This was the safety margin for bilinear filtering. The adjacent memory belongs to depth data and forced a synchronous download.

## Change and investigation

Dropping the margin for every sprite would clip magnified edges and rectangles snapped outwards. For the existing Fast orthographic path, calculate the snapped height in host pixels and the actual V span. If the end stays within the requested source and the slope is at least 1.25 texels per host pixel, the final sample center is at least 0.625 texels inside. Keep the original bounds when that test fails.

## Verification

- Before the change the 272-to-68 regression requested 274 rows. At 2× and 3× it now requests 272, while 8× retains a margin. 373/373 unit tests, the build, 34/34 standalone WebGPU cases and 7/7 GPU fixtures passed.
- A two-second Chrome window on the battle palette showed no GPU downloads across 59 frames. Ten uninstrumented one-second HUD samples ranged from 28 to 30 FPS (mean 29.7). Exited the panel and executed a sword skill in combat.
- Moved Sword Art Online Infinity Moment from alert to ingame. New data creation and the opening battle are verified. Later areas, audio across the game and sustained speed are not verified.

## Screenshots

Same Chrome profile, 2× Fast render settings, about 4.8 seconds after restoring slot 2. Idle animation varies. Check the glow and bottom of the frame for lost rows.

![Before, Sword Art Online first battle and tutorial dialogue](./images/2026-12-20-downsample-filter-margin/before.png)

![After, the same Sword Art Online battle and tutorial dialogue](./images/2026-12-20-downsample-filter-margin/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-20
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
