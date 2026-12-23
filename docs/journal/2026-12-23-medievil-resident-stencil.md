# Keep stencil on an idle depth plane

## Problem

The 4× renderer backed up and restored 2,048 × 1,088 stencil bytes on each of three passes per frame in Dan's Crypt. Both main color buffers share a depth plane, while the 64 × 64 effect has its own. The old code copied the entire plane even when the same color returned to an unchanged depth attachment.

## Change

The [framebuffer](../../src/core/gpu/webgpu/framebuffer.ts) records the destination of a pending stencil backup on each depth plane when taking a lazy snapshot. It keeps the scaled stencil in place until the color moves, the depth plane is reassigned, or another color needs that plane. CPU uploads can precede command submission, so a displaced backup goes on the queue before such an upload. The depth mask preserves its padding and synchronous mapped snapshots retain eager backups.

PPSSPP's GPU/Common/FramebufferManagerCommon.cpp defers rebuilding stencil after format changes. Jpcsp's graphics/VideoEngineUtilities.java copies stencil into the alpha bits of the active GE color format. The WebGPU implementation retains the existing color ownership and full-resolution stencil.

## Verification

- With the new test against the previous framebuffer, the two returning targets made two redundant restores. The same test now records zero saves and restores for that pair and checks copies when changing pairs. An initial test fixture omitted the matching 64 × 64 viewport, making the color region overlap depth. The corrected fixture checks the row count.
- The [WebGPU test](../../test/gpuRestoreTest.ts) reads first and last stencil bytes after a shared depth swap, a depth-only switch and a cache eviction. All 89 standalone GPU checks passed. Build, 637 unit tests, 12 server tests and 23 selected PSP tests passed, including stencil writemask and depth precision. The first run failed a separate asynchronous UMD timing assertion. It passed on rerun and in eight isolated ISO suite runs.
- In isolated headless Chrome with the same 4× settings, 174 full stencil transfers in 29 presentations fell to 56 in 28, saving 8.5 MiB of copies per frame. Two seven-second runs from slot 4 with forward held for 6.5 seconds gave 36.8 and 39.6 FPS before, 35.6 and 38.7 after. Both reached the next room. These samples show a bandwidth reduction with no demonstrated FPS gain. The small GPU read still took 341 ms across 48 calls in a 1.9 s sample. Keep MediEvil in the slow group.

## Risk

Additional submissions are possible when a live depth plane is evicted or overwritten by a CPU upload. Workloads with frequent changes in stride or overlapping VRAM still need game coverage.

## Execution metadata

- Date — 2026-12-23
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
