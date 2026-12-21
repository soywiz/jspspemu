# Keep a scaled framebuffer after an unchanged CPU read

## Observation

Ghost Recon Predator rotates 512 × 272 RGBA8888 pages at 0x04000000, 0x04088000 and 0x04110000. A four-byte guest read at offset 0x5050 triggered a full download. On the next bind, the renderer uploaded all 557,056 bytes again. The scaled texture still contained the original image.

A prototype fetched one aligned pixel and its stencil using a 1 × 2 canvas. Six samples matched the bulk result of 0x0094724f. It added 79 tiny reads on top of the original 79 full reads. The CPU worker showed 156 four-byte probes on a 12 × 13 grid starting at (20, 10), spaced by 40 and 20 pixels. The first request had hidden all the later probes from the GPU trace. Dropped the prototype.

## Change

In `src/core/gpu/webgpu/framebuffer.ts`, allow a valid, complete 32-bit surface to keep its color and restore its stencil when lazy readback is enabled and guest memory matches its already downloaded image. Reject partial coverage, dirty spans, superseded data or overlapping pending writes. In `readback.ts`, compare every native word with cached pixels. Never start a fresh read from a possibly recycled staging buffer. Checking the entire page covers changes through mutable memory views.

## Verification

- The new assertion in `test/gpuTest.ts` failed by 557,056 bytes before the change. It now checks zero additional upload, stencil restoration and a full upload after changing the very last byte through a mutable view.
- Build, 471 unit tests, two server tests, 54 standalone WebGPU cases and 32 graphics PSP tests passed.
- Compared f072fdf2 and the new build with the same save and input. Repeated the comparison after an early run missed the worker instrumentation. Both valid runs produced 157 presentations and 305 vblanks in 5.1 seconds. Each needed 79 downloads. Full page uploads fell from 79 to zero, saving about 42 MiB. The 79 comparisons took about 12.4 ms total. Presentation rate stayed at 30.8 FPS.
- Created a profile, reached the first mission and loaded the same profile from the Memory Stick after a cold start. A character in the Spanish save description needs investigation.

## Limits

The grid still requires a CPU-visible copy. Comparing a whole page costs memory bandwidth. Other formats retain their previous path. Multiplayer and later missions remain untested.

## Screenshots

Chrome at 4× with both workers. Load slot 2 at the helicopter in the first mission on Easy, hold forward for 5.1 seconds and capture after 3.57 seconds. The rotor and teammates can move slightly between runs.

![Before, Ghost Recon Predator first mission movement tutorial](./images/2026-12-21-ghost-recon-reuse/before.png)

![After, Ghost Recon Predator first mission movement tutorial](./images/2026-12-21-ghost-recon-reuse/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
