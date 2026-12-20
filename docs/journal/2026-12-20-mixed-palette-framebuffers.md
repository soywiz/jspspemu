# Read CLUT32 indices across overlapping color targets

## Problem

The flashlight pass in Silent Hill Shattered Memories (ULES01352) uses the low and high halves of the same CLUT32 source at 0x0404c000. A 512-wide RGB565 write with a 1024-pixel pitch replaces the left half of every sampled RGBA8888 row. Neither snapshot alone covers the palette input. The first lookup downloaded both targets.

## Change and investigation

- In `src/core/gpu/webgpu/framebuffer.ts`, check surviving ranges at equal byte pitch. Each source must own a complete rectangular strip, aligned to index boundaries. Use only a disjoint cover of every requested row. Incomplete views fall back to memory.
- Dispatch the existing palette kernel over each strip with its own destination column, word offset and pitch. The packed plane holds two 16-bit samples per index. Preserve raw indices for serialization and immutable palette parameters for deferred draws.
- A single-snapshot lookup would have selected stale left-hand pixels. Both new regression tests failed to capture the source before this change. The tests now compare every result to guest memory or the CPU palette converter.

## Verification and limits

- Build, 403 unit tests, server check, 43 standalone WebGPU tests and 24 graphics PSP autotests passed. Tested all four channel shifts with independent palettes and nonzero source rows.
- Chrome resolved the new device sync import. One launch under concurrent graphics tests waited in `sceKernelWaitThreadEnd` for `soundThread` at the title. A standalone restart passed the profile menu, interview and crash. The timing issue is still open.
- In the crash sequence all 28 observed palette captures stayed on the GPU. At the stationary walking prompt the worker recorded 120 downloads and 60 color uploads over 60 frames in 2.65 seconds. The previous run had 218 downloads and 109 uploads over 54 frames in 2.46 seconds. The reduction from four to two downloads per frame only moved throughput from about 22 to 23 FPS. Remaining waits still dominate.

## Screenshots

Same 2× render settings and first walking prompt after the questionnaire. Snow and idle animation vary between launches. The flashlight and snow should retain their colors.

![Before, Silent Hill first street and flashlight](./images/2026-12-20-mixed-palette-framebuffers/before.png)

![After, Silent Hill first street and flashlight](./images/2026-12-20-mixed-palette-framebuffers/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-20
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
