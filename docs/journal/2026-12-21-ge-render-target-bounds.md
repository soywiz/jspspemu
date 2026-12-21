# Avoid scanning disjoint GE render targets for each mip level

## Problem

The Gran Turismo race now loads, but its own stopwatch advanced about 2.35 seconds in a 5.10 second capture. Counting vblanks alone hid the slowdown. The GPU worker spent 162 of 2,374 profile samples in overlapsRenderTarget. In a separate instrumented interval, all 1,860,116 queries over 33 frames missed the pending color and depth ranges.

## Change

Track the outer bounds of the pending ranges. Reject disjoint queries before iterating the map. The first target after a flush starts a fresh interval. The test runs on physical addresses after VRAM translation. Wrapped reads still force a barrier, and overlapping queries still examine gaps, pitch, scissor padding and depth writes.

## Checks and limitations

- The regression initially observed two scans for two disjoint reads. It now sees zero and checks expansion in both directions, a gap between targets, an edge overlap and reuse after clearing.
- Build, 507 unit tests, both server checks and 50 targeted PSP runs for transfers, synchronization, rendering and textures passed.
- Replayed Apricot Hill slot 1 in Chrome at 4×. In a slower session a prototype improved 135 presentations in 5.125 seconds to 143 in 5.112. With the built change, temporarily widening the interval to all VRAM gave 207 in 5.117 seconds. Restoring the normal bounds gave 222 in 5.100 seconds. Both had zero synchronous readbacks. Absolute throughput varied between sessions. The race still fell short of 60 FPS.
- No changes to the set of GPU writes or to rasterization. Broad overlapping ranges may see little improvement.

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
