# Read the color planes together at the GE exposure barrier

## Problem

The [resident fog pass](2026-12-23-cars-gpu-depth-mask.md) deferred the read of the previous LCD, the final scratch column and the fogged scene. The projected exposure filter immediately needed all three. Speculative copies of every scene were rarely ready in time. Using three synchronous canvas reads here also blocked the GE worker while the host drained its queue.

## Change

The [GE worker](../../src/emu/gpu_worker.ts) passes its paused state to the [renderer](../../src/core/gpu/webgpu/driver.ts). Just before returning from a barrier for a projected strip reduction, the renderer finds the scene and the snapshots occupying the destination pitch. It queues up to three complete native color planes in [one staging buffer](../../src/core/gpu/webgpu/framebuffer.ts) and awaits a single map. Partial surfaces and snapshots containing depth keep the ordinary read path. No game identifiers are involved.

The [snapshot code](../../src/core/gpu/webgpu/readback.ts) retains the source buffers through completion and prefers any synchronous result obtained during the wait. An initial cancellation test exposed a destroyed staging buffer whose state still appeared mapped in Deno. Acquiring the byte range now participates in cancellation handling. Only an acquired mapping is unmapped, and all retained references are released.

## Verification

- The [WebGPU regression](../../test/gpuRestoreTest.ts) covers concurrent access, early release, partial rows and cancellation. The build, 206 GPU unit tests, 88 standalone WebGPU cases, 629 unit tests, 12 server tests and 15 targeted PSP graphics cases passed. A separate Lights launch on localhost port 8001 started both workers without a page error.
- The first prototype lived on a single framebuffer instance and disappeared on restore. With the integrated code, repeated slot 2 loads in Chrome at 4× gave 175 WebGPU presentations in 6.046 seconds (28.9 FPS) and 352 in 12.054 seconds (29.2 FPS). A 1.9-second trace covering 56 presentations reported no getImageData calls.
- A fresh load with Cross and analog steering through the first turns gave 444 WebGPU frames, 888 vblanks in 15.065 seconds, 29.5 FPS and 98.3% guest speed. The previous 6-second sample gave 25.4 FPS. Moved Race-O-Rama from slow to ingame. Some one-second windows still dipped to 27.9 FPS. Other tracks, whole races and audio remain unverified.

## Execution metadata

- Date — 2026-12-23
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
