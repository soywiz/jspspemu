# Combine consecutive depth-to-stencil sprite strips

## Problem

The Race-O-Rama fog pass applies a T16 lookup, an RGB-only copy and a 565 copy for each of 30 columns. The three sprites touched the same scratch pixels every time. This generated 24,480 invalidations per pass and repeatedly updated intermediate bytes that no later command observed.

## Change

The [GE loop](../../src/core/gpu/gpu_core.ts) still processes each register, jump and sprite. It buffers only [validated strips](../../src/core/gpu/gpu_transfer.ts) with contiguous color columns and matching depth runs in the two halves of mirror 1. The bank selection was checked in the Chrome worker against the inverse depth mapping for all 30 columns, including the jump from byte 960 to byte 32. For aligned, separate banks with 1024-byte translation the final effect is a change to the high byte of every visible word, plus a copy of the last column to scratch. Publish two regions per row.

Partial sequences, state changes outside the register whitelist, stalls, command fetches from VRAM and incompatible sprites materialize their pending work in order. A separate pending write in a depth gap still takes the individual strip path.

## Verification

- The [shared-memory regression](../../test/gpuTest.ts) failed with 24,480 notifications instead of 544. It now checks every visible word, all color padding, the last scratch strip, a scratch neighbor, the vertex cursor and an interruption just after the second indexed lookup.
- 206 GPU unit tests, 86 standalone WebGPU tests, the build, 629 unit tests, 12 player server tests and 15 targeted PSP graphics cases passed.
- An isolated Chrome worker reported 25 whole-row updates in 25 fog passes. Restoring slot 2 and accelerating for 5.5 seconds at 4× produced 138 WebGPU presentations in 6.046 seconds (22.8 FPS, 276 vblanks), previously 22.2 FPS. Timing varies between runs. The synchronous reads of the display, scene and depth still limit racing speed.

## Execution metadata

- Date — 2026-12-23
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
