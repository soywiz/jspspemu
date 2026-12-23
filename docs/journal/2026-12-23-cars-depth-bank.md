# Reuse resolved depth banks when reading paletted strips

## Problem

The 30 indexed depth sprites used for fog in Race-O-Rama did 8,160 view allocations and VRAM checks per racing frame. Each group samples 272 aligned 32-byte runs with translated bank addresses.

## Investigation

- Temporarily skipping the strips in the isolated worker reached 24.5 FPS. Skipping the first exposure reduction separately reached 23.4 FPS. Both lose game data and were discarded.
- A speculative map of all three large snapshots was ready for 46 of 82 previous LCD reads and none of the scene or fogged scene reads. Prefetching only the display was ready for 62 of 111 reads and did not give a clear gain. These experiments left the download policy unchanged.
- Reading a whole physical range unconditionally made the loop faster but could resolve an unrelated pending write between rows. The [strip code](../../src/core/gpu/gpu_transfer.ts) now takes one physical view only when the complete bank is readable. Each logical row still maps through the active eDRAM translation. A bank with pending data retains the per-run path.

## Checks and limits

- The [GE regression](../../test/gpuTest.ts) initially counted 272 accesses instead of one. It now also places a pending write between sampled runs, repeats the draw and checks that the write remains pending and the last row still maps correctly.
- 205 GPU unit cases, 86 standalone WebGPU cases, the build, 628 unit tests, 12 server tests and 15 targeted PSP graphics cases passed.
- Chrome counted 10,535 views over 35 frames, or 301 per frame. The first strip used 272 accesses and the other 29 took one each. Slot 2 at 4× with Cross held for 5.5 seconds presented 134 frames in 6.034 seconds (22.2 FPS, 268 vblanks), previously 21.7 FPS. This small difference is sensitive to scheduling. The confirmed gain is fewer memory accesses. Large synchronous readbacks remain and the disc stays in the slow group.

## Execution metadata

- Date — 2026-12-23
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
