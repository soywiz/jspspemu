# Reuse full-width canvas data during framebuffer downloads

## Investigation

The [sprite change](./2026-12-21-shattered-memories-masked-sprites.md) left one synchronous read per image on the first snowy street. The transfer to ordinary RAM uses the first 128 RGB565 pixels of each 512-pixel row. In an isolated worker, a trial reading just those columns matched the original transfer across 884,736 halfwords. In eight alternating windows, the original presented 236 frames over 8.78 s and the trial presented 240 over 8.80 s. Waiting for the GPU still dominated and reading a subset could force another wait on later accesses. Discarded the trial and restarted the worker.

## Change

The WebGPU canvas already supplies a fresh, opaque RGBA image with the right stride for a full-width RGB565 snapshot starting on row zero. Return that view when there is no depth. For matching full-width color and depth planes, merge stencil into color before unpacking depth in place. `src/core/gpu/webgpu/readback.ts` keeps the separate allocation for offset, partial-width and mismatched layouts. No changes to guest access timing or lazy snapshot ownership.

## Verification and limits

- The new `test/gpuTest.ts` case initially failed the buffer identity check. It covers a nonzero view byte offset, simultaneous depth and stencil, the last element and a shifted color window. Build, 476 unit tests, both server checks, 55 WebGPU tests and 16 graphics PSP cases passed.
- In Chrome the previous version reused zero of 28 canvas allocations. The new build reused all 61 in 2.31 s at 4× after a cold slot 1 load. That avoided 61 MiB of temporary arrays in that window. Canvas readback still allocates its own image.
- Holding forward for 5.1 s produced 139 presents before and 138 after, within run-to-run variation. There is no measurable frame rate gain here. The game still performs a synchronous transfer once per image.

## Screenshots

First street from slot 1, 4× in Chrome, holding forward. Both screenshots were requested at 3.57 s. The falling snow changes between runs.

![Before, Shattered Memories approaching the red containers in the first street](./images/2026-12-21-shattered-memories-canvas-planes/before.png)

![After, Shattered Memories approaching the red containers in the first street](./images/2026-12-21-shattered-memories-canvas-planes/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
