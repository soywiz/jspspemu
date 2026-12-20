# Upload only new geometry when uniforms wrap

## Problem and change

A full uniform buffer splits one GE submission across several WebGPU encoders. Geometry keeps its offsets because the next draw can reuse indices already loaded. The old submit path sent the whole accumulated geometry every time. Resetting the geometry offset on the uniform boundary would also invalidate the draw in progress.

Commands now tracks the number of bytes already queued in the current geometry buffer. Each submit sends just the aligned suffix at its existing offset on the same queue. Starting a new geometry stream resets both cursors. The developer counter counts the actual writes. No change to rendering accuracy or PSP state is needed.

## Evidence and risk

- The new fake-queue test reproduced writes of 4, 12, 12 and 4 bytes. It now sees 4, 8 and 4 bytes, checking source and destination offsets, padding, a wrap with no new geometry, a new stream and the upload counter.
- Build, 433 unit tests, server check, 12 PSP GPU cases and 50 standalone GPU tests passed.
- Compared the compiled methods in one Chrome worker at 2× at the same fence in The Warriors. Discarded a first trial because a profiling hook shadowed the updated submit method. In the verified run the three geometry ranges began at 0, 751016 and 1354280 bytes. Peak upload for the large submission fell from 9,166,360 to 7,060,992 bytes. It presented 121 frames in 5.303 s before and 125 in 5.304 s after. This is a small FPS difference, within the variation between runs.
- Geometry must remain append-only until begin. Future code that edits an existing range would need to mark it dirty. The camera view still runs below 30 FPS.

## Screenshots

The same camera direction and display scale, with idle character animation.

![Before, The Warriors camera tutorial in Coney Island](./images/2026-12-20-webgpu-geometry-upload-ranges/before.png)

![After, The Warriors camera tutorial in Coney Island](./images/2026-12-20-webgpu-geometry-upload-ranges/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-20
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
