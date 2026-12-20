# Cars Race-O-Rama readback comparison

## Problem

The [strip reduction change](./2026-12-20-cars-bilinear-reduction.md) removed repeated downloads during exposure calculation. Driving was still slow. A short worker profile attributed 1,288 of 2,389 samples to getImageData.

## Experiment

In the isolated browser, restored slot 2 and held Cross while driving at 4×. Temporarily made the lazy capture method return undefined to force the GPU buffer mapping fallback. Kept packed texture restoration on the GPU. Restored the original method after the run.

| Readback | getImageData calls | Presentations | Host time | FPS |
| --- | ---: | ---: | ---: | ---: |
| On demand | 458 | 83 | 5.109 s | 16.2 |
| Mapped buffer | 0 | 79 | 5.101 s | 15.5 |

## Decision and risks

Eliminating the canvas calls moved the wait to a different part of the frame. The sample was short and the runs advanced by different amounts of guest time. There was no measured presentation gain to justify replacing the default. Native resolution reached 20.2 FPS in a separate driving run. Kept the 4× default and classified this disc as slow. The remaining reads include display, depth and exposure surfaces. No runtime change from this experiment.

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

> Va super lwnto?

## Execution metadata

- Date — 2026-12-20
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
