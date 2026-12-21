# Reuse full mip chain overlap checks within one GE batch

## Problem

The Gran Turismo GPU worker repeated the same checks against pending color and depth writes for every strip. During a one-second sample the list issued 616,482 checks for ordinary PRIMs. Of those, 536,326 followed a negative check in the same batch. Rechecking them never found a new overlap in that sample.

## Change and counterexample

A list reuses a negative result only until it finishes the batch. A screen tile has its own footprint, so its result is never cached. The first implementation broke the indexed feedback regression. Two draws of six indices turned into a single draw of twelve because indexed meshes register writes even before the batch ends. Registering such a target now invalidates the check immediately. The next PRIM can wait and retry as before.

## Verification

- The new regression initially saw four queries instead of one for unchanged strips. It also checks that changing just the second texture address to point at the previous target still submits that target exactly once. The test needs a mipmapped minification filter for the GE to use level one.
- Chrome at 4×, slot 1, Apricot Hill, holding Cross for about 5.1 s. The preceding build presented 204 frames in 5.115 s and the final build presented 227 in 5.115 s, with no synchronous downloads. The final six seconds of channel 4 had 281 full callbacks. A separate sample measured 54,003 checks across 42 frames with no duplicates between flushes. Timing varies with host load and traffic. The race still runs below 60 FPS and stays in ingame.
- Build, 509 unit tests, both server checks and 52 PSP cases passed, including texture filtering, rendering to a texture, GE mirrors, vertex continuation, depth and transfers. Future changes that publish additional targets before finishing a batch must also invalidate the cached result.

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
