# Group independent tile passes without changing the last draw

## Problem

After [sharing destination copies](2026-12-20-shared-grid-feedback.md), Blue Coast Act 1 still switched between a 512-stride RGB565 surface and a separate 256-stride RGBA8888 effect about 120 times per frame. Each switch closed a WebGPU submission and restored a target.

## Change

Only consider verified screen tiles in full fast-mode transfers with one immutable image range. Check actual framebuffer extents, depth, stencil, normals and lighting. Keep draw order within each disjoint destination, preserve the last draw and leave the recorded batch array intact for debugging and saved frames. Stop at unrelated draws, a different image, overlapping targets or a third destination.

## Investigation notes

A first attempt required the second destination to be last. The actual sequence starts and ends with three draws to the first target. Restricting the reorder to the prefix ending on the last effect tile grouped 357 screen draws and 60 effect draws while leaving the final three in place. The effect target now needs one selection per frame.

## Verification

The ordering regression failed on the old path. It covers interleaving, trailing draws, a real overlap, depth use, different source snapshots and unrelated batches. The build, 320 unit tests, 12 WebGPU PSP cases and five WebGPU framebuffer restore tests passed.

The same [countdown image](2026-12-20-sonic-screen-tiles.md) matched the original pixel for pixel on presentation three. At 2×, instrumented runs averaged 27.75 FPS from the start and 28.76 FPS over 19 seconds from another save inside the stage. The regular browser build showed 29–30 FPS while running and jumping from both saves. A save request had timed out during the earlier 3 FPS experiment. Saving to an empty slot and reloading succeeded during normal play after these optimizations. This does not establish that every busy save can complete.

Moved the European copy of Sonic Rivals 2 from the slow category to ingame. Only Blue Coast Act 1 was exercised. Other stages and rendering scales remain unverified.

## Execution metadata

- Date: 2026-12-20
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
