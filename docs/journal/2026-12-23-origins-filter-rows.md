# Keep both clamped filter rows on the GPU

## Problem

The upstairs fire in Silent Hill Origins (ULES00869) ran at 40.9 FPS in Chrome with JS dynarec, both workers and a 4× render scale. The [previous change](2026-12-23-origins-split-rows.md) handled the split depth rows. A separate clamped RGBA8888 texture at `0x0404C000` still read 4,096 bytes at `0x040D4000` for two rows beyond the 272-row image. The rows overlap the RGB565 display pages. In 83 presentations this forced 83 whole 480 × 272 downloads, taking 1,088 ms of a 1,922 ms trace.

## Investigation and change

A temporary 272-row cap at the upstairs entrance delivered 113 frames in 1.903 seconds, but discarded filter taps that the game could sample. The [framebuffer](../../src/core/gpu/webgpu/framebuffer.ts) now uses the wrapped tap collector for up to two trailing clamped rows as well. Each row keeps the native packed words still owned by GPU snapshots and captures only intervening gaps from RAM. An unaligned or unsupported fragment still goes through memory.

## Verification

- The [regression](../../test/gpuTest.ts) originally triggered a whole snapshot read. It now verifies zero reads during capture and upload, both native offsets, four RAM gaps and byte equality after modifying RAM. A fixture type error was fixed by passing the filled array's backing buffer to `writeBytes`.
- Build, 624 unit cases, 11 server checks, 82 standalone WebGPU cases and 15 targeted PSP GPU autotests passed.
- Saved the slow position in slot 2 and loaded it from a fresh page. The baseline was 293 presentations in 7.155 seconds (68.5% guest speed). The new run gave 376 in 8.031 seconds (46.8 FPS, 78.1% speed), then 289 in 6.025 seconds (48.0 FPS). A separate 92-frame trace recorded zero full downloads.
- This scene remains GPU limited. A three-second sample spent 1.73 seconds waiting on submission fences. A frame contained 14 stencil saves and seven restores at 2048 × 1088. These are candidates for further profiling.

## Execution metadata

- Date — 2026-12-23
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
