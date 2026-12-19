# Keep OutRun's reflection format changes in WebGPU

## Problem and evidence

[Direct sampling](2026-12-19-outrun-reflections.md) still left four synchronous readbacks per frame. The GE rendered two effects at 0x040cc000 and 0x040d4000, rebound them as RGB565 for blending and then sampled their words as RGBA4444 or RGBA5551. Reusing the expanded colors would have assigned different meanings to the same bits.

## Change

Pack pairs of native 16-bit words in the space already reserved for RGB565. The restore shader expands the words in the destination format, including stencil. A texture with a single intact source can reinterpret that snapshot using a compute pass. Cache entries include the requested format. Saving the texture uses the original word layout. Partial or overwritten views still fall back to memory.

## Verification

The round-trip regression failed on a download from `ensureColorRows` before the change. All 65,536 inputs to each 16-bit decoder and the RGBA8888 to RGB565 alias matched the CPU converter. The build, 303 unit tests, server check, 12 selected PSP tests and all five WebGPU restore tests passed.

From isolated slot 1 at 2×, the same 82–100 s guest window reached 29.48 FPS at 99.86% guest speed. The previous builds measured 11.59 and 19.81 FPS. After warm-up there were zero synchronous snapshot downloads or framebuffer row uploads during the measured run. The ordinary build showed 30, 29 and 30 FPS while accelerating past the first bend. WipEout Pulse still displayed its first turn and averaged 27.65 FPS over 72 seconds including warm-up.

The water contains black patches on the beach. The same issue reproduced with the framebuffer from b94ba982 and the same isolated slot 2. That visual issue remains separate from the performance change.

## Execution metadata

- Date: 2026-12-19
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
