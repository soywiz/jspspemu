# Keep a TRXKICK save and restore on the GPU

## Problem

The sun occlusion pass in Burnout Dominator preserves a 14×14 patch. Each source row starts 2,048 bytes after the previous row. The temporary area uses a 256-byte pitch. Reading the first 56 bytes forced a download of 272 color and depth rows.

## Investigation and change

Following the backend-first transfer in [PPSSPP](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/GPU/GPUCommon.cpp#L2456-L2484) and the [Jpcsp transfer sequence](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/graphics/VideoEngine.java#L3410-L3473), give the active renderer a chance to service disjoint linear 32-bit VRAM copies after the GE barrier. Preserve cache notifications, timing and row ownership. Fast WebGPU can retain the original RGBA snapshot and copy its surviving spans into the next target without waiting for a CPU read. The pending write still supplies the exact bytes when the guest reads the temporary copy. Bound outstanding rectangles and use the original path for overlap, mirrors, unsupported sources, stale snapshots and precise mode.

Retaining the original page initially made the next CLUT8 lookup download all 272 rows. The restored patch split the page but left the four-byte lookup intact. Check the surviving range for single-row views. This brought the paused turn to 124 downloads over 83 frames in the prototype, compared to 268 over 134 frames before. A separate texture read reaches the temporary buffer on every other frame.

## Verification and limits

- The round-trip regression downloaded the source immediately before the change. It now covers source replacement, pitch padding, snapshot lifetime, untouched versus replaced palette indices and deferred guest reads.
- A WebGPU test copies rows from a narrow source, overwrites one destination pixel from CPU memory, and checks all four pixels after rebinding. The source throws on download.
- Build, 416 unit tests, isolated-server test and 48 standalone WebGPU tests passed. The 31 targeted PSP cases passed on the first implementation. Consolidating the row-offset calculation was then checked with the unit and WebGPU suites.

## Screenshots

Paused view at 2× during the live transfer experiment, before and after retaining the copied pixels. The effect remains visible over the roadside signs. The prototype tracked individual rows. The committed implementation tracks one rectangle per transfer.

![Before, Burnout Dominator at the first bend with the sun above the chevrons](./images/2026-12-20-burnout-resident-transfer/before.png)

![After, Burnout Dominator at the first bend with the sun above the chevrons](./images/2026-12-20-burnout-resident-transfer/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-20
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
