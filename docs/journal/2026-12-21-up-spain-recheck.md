# Up Spain at 4× after the worker cache fix

## Problem

The [earlier tutorial checks](2026-12-20-up-direct-vertex-lanes.md) used 2× and left inconsistent frame pacing on the first path. The default resolution has since doubled on both axes.

## Verification

Created J1R and used the game's save dialogue. The introductory movie counter read 22 FPS while 4.271 seconds elapsed on the guest in 4.279 host seconds. The two active sound channels each supplied 1,500 complete callback buffers in a separate 32-second window. Measuring only WebGPU presentations in the movie produced zero because it uses the software display.

The [worker cache fix](2026-12-21-worker-block-collisions.md) brought the jump prompt to 59.87 FPS and the opening walk to 58.44. Restored slot 4 in a fresh page with the ordinary player, moved the rock with Russell, switched to Carl, jumped onto the new platform and checked recovery after a missed landing. The first approach briefly showed 46 FPS after restore. The rock sequence and platform returned to 60 FPS. Another cold start found the 88 KB J1R chapter 1 save with its thumbnail and loaded it into the main menu.

Moved the Spanish disc from ingame to perfect for the section tested. This is a compatibility check of chapter 1. Later levels, mini-games and sustained performance during new area loads remain untested.

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
