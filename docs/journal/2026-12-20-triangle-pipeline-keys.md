# Avoid serializing the common WebGPU triangle state for every draw

## Finding and change

A sample of The Warriors used seven pipeline configurations. The worker profile spent 53 of 1,995 samples inside pipeline lookup, which serialized a full state object even when it matched the previous draw. Reusing the last object by identity is unsafe. The nibble stencil path modifies masks between draws.

Use a numeric key for triangle lists with the standard stencil masks, no stencil test and either opaque color or ordinary source-alpha blending. The color write mask, depth write, blend enable, culling and depth comparison each have disjoint bits. Other draws use the full string key. The Map distinguishes numbers and strings. Both paths create exactly the same WebGPU descriptors as before.

## Verification and limits

- The new test checked 108 combinations using one mutable descriptor, then failed on the old string keys. It now also separates other blend factors, stencil state, stencil writes and lines.
- Build, 436 unit tests, server check, 14 PSP GPU cases and 50 standalone GPU tests passed. A future new pipeline field must either be included in the fast key or exclude those draws.
- Compared compiled pipeline lookup methods at 2× in the same Chrome worker. The two samples presented 156 frames in 6.219 s and 160 in 6.208 s. The difference is small enough to vary with load.
- Across all changes the fixed fence view went from 69 frames in 5.104 s to 144 in 5.644 s (13.5 to 25.5 FPS). Rotating the camera yielded 151 in 5.101 s. Walking yielded 96 in 3.411 s. Keep the game in the slow group pending further work.

## Screenshots

Same camera and resolution. The fence and objects behind it remain visible as the characters move.

![Before, The Warriors camera tutorial looking through the fence](./images/2026-12-20-triangle-pipeline-keys/before.png)

![After, The Warriors camera tutorial looking through the fence](./images/2026-12-20-triangle-pipeline-keys/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-20
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
