# Reuse mapped WebGPU upload buffers

## Investigation

Chromium used hundreds of temporary staging allocations per replay after [moving large GE uploads onto a mapped buffer](2026-12-28-spider-man-mapped-webgpu-uploads.md). The reuse experiment retained staging buffers after their copies had been submitted and requested a write map for the next upload. A buffer became available when its map completed. [WebGPU buffer mapping](https://www.w3.org/TR/webgpu/#dom-gpubuffer-mapasync)

In the six-launch comparison at 4× and xBRZ, rounding reusable allocations to 256 KiB reduced first-load allocations from 471 to three. The second-load median fell from 2,622 to 2,550 ms. Rounding to powers of two gave a second-load median of 2,576 ms. All 12 windows matched 378 enqueues, 156 presentations and the final captured pixels.

Writing geometry and uniforms directly into a mapped allocation during encoding was also tested. The tighter capacity estimate raised the second-load median from 2,611 to 2,697 ms. A roomier estimate reduced it to 2,564 ms, while first loads increased from 2,859 to 2,894 ms. Both estimates allocated more bytes than they uploaded. Eleven windows matched the reference, with one tighter-variant first load excluded for having fewer enqueues and presentations.

## Change

Large uploads take the smallest available mapped buffer that fits. Reusable sizes round up in 256 KiB steps and individually cap at 4 MiB. The renderer retains at most 12 buffers and 32 MiB, evicting undersized idle buffers when a new one needs room. If the usable buffers are still in flight, it can create a temporary buffer and keep submitting.

The renderer requests a new map only after submitting a buffer's copy. Mapping failures remove that buffer, and disposal releases both idle buffers and pending maps. The geometry layout and draw submission order remain the same.

## Verification

- The new unit regression originally found zero remap requests. It checks that an in-flight buffer cannot be reused, that a completed map makes the original buffer available with fresh bytes, and that rejected or pending maps release their buffers once.
- In the eight-launch comparison of the final builds, the first-load median fell from 2,898 to 2,849 ms and the second-load median fell from 2,643 to 2,592 ms. First loads used three staging allocations instead of 471. Second loads used one or two allocations instead of 516. One control window with 154 presentations was excluded. All 15 included windows produced 378 enqueues, 156 presentations and byte-identical captures. Spider-Man 3 still runs below the original rate in this encounter.
- The web build passed, along with 1,036 unit checks, 12 serving checks, the 128-case integration shard including standalone WebGPU tests, and nine selected PSP rendering cases.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
