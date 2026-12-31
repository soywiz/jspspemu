# Specialize repeated through sprites on WebKit

## Problem

The Vineta K start in WipEout Pure is below full speed at 4×. In matched 180-VBlank traces from the same local grid snapshot, the warm replay rendered 176 images at 36.75 FPS at 4× and 46.88 FPS at 1×. The 4× replay spent 1.66 seconds in 196 GE canvas read regions over a 4.79-second window. Canvas read regions took 0.55 seconds at 1×. The elapsed time in CPU VRAM access includes overlapping GE work.

## Change

The trace showed recurring solid and textured through sprites on 256-pixel-wide RGBA8888 effect targets. Their GE effect masks were `0x40005` and `0x44805`. The latter used the base texture level with linear filtering and zero edge bias.

Reuse the asynchronous WebKit shader cache for those exact masks at 4× and above. Admit each variant after the first 30 presented frames and 40 matching draws. The general shader renders while compilation is pending. The textured variant uses the existing integer sampling code with linear base-level filtering specialized at pipeline creation. Blend, stencil, and depth state still come from the original pipeline descriptor.

## Investigation notes

- Exporting an `ImageBitmap` for the canvas capture reached 34.67–35.79 FPS in two warm runs. Its controls reached 35.52–35.86 FPS. This did not reduce the wait reliably.
- Reading the guest's two bytes through a smaller canvas region reached 31.38–32.80 FPS. A targeted GPU buffer map reached 35.20–35.26 FPS. The warm controls for these experiments reached 35.38–37.31 FPS. These readback changes were dropped.
- The prototype that specialized both shader masks reached 37.93–38.63 FPS in two warm runs at 4× with native textures. Its controls reached 35.97–36.88 FPS.
- The rebuilt version averaged 37.29 FPS warm with native textures at 4×, compared with 35.42 FPS across two alternating controls. The individual runs overlapped. The first replay averaged 35.23 FPS with specialization and 34.70 FPS in the controls. The longest first-replay intervals were 143–144 ms with specialization and 129–131 ms in the controls.

- In the isolated 360-VBlank run at 4× with xBRZ, only the GE worker bundle changed. The first replay averaged 37.61 FPS with specialization and 34.59 FPS across the controls. Warm replays averaged 38.08 and 36.42 FPS, respectively. All four launches presented 356 images on both replays. The warm 95th-percentile guest VBlank intervals were 29.94–32.50 ms with specialization and 31.86–33.86 ms in the controls. An earlier comparison of complete bundles had overlapping results and one 28.31 FPS control.

## Verification

- The pipeline admission regression failed before the change. It passed afterward along with 1,782 unit tests and 14 local server tests. The build and type check passed.
- A deterministic 4× WebGPU fixture confirmed that both asynchronous pipelines were selected. The 18,432 RGB pixels matched the general shader exactly in headless WebKit, Chrome, and Deno, including the linear texture with source alpha blending.
- Eight retail-independent PSP fixtures covering rectangles, nearest and linear filtering, mipmaps, blending, render-target copies, and texture modes passed with both Wasm and the interpreter.
- The benchmark uses a local European copy, split CPU and GE workers, scripted input from the same snapshot at guest VBlank 4,283, and no display post-processing. It recorded no JS dynarec compilations or Wasm failures. WipEout Pure remains in `5. slow`. The synchronous guest VRAM reads still limit this segment. Native Safari was not measured.

## Execution metadata

- Date 2026-12-31
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
