# Keep FlatOut's mixed framebuffer texture resident on the GPU

## Problem and change

The first race repeatedly samples a 256 × 256 RGB565 texture whose first rows can belong to a newer RGBA8888 render target. One row of that target contains two complete RGB565 texture rows. Falling back to shared VRAM for those rows caused synchronous framebuffer downloads.

The framebuffer texture collector now decodes the native words of RGBA8888 rows with the existing packed RGB565 shader when complete destination rows fit in a source row. It respects the source row pitch and the surviving VRAM ranges. A row supplied by the CPU still uses the normal texture upload path.

## Verification

- The new GPU regression fails on the previous framebuffer implementation at the synchronous download. It passes with the change, compares every texel against the mixed native words, and checks that only the CPU replacement row uploads. All 44 direct GPU framebuffer and draw tests passed.
- The Wasm PSP fixtures `gpu/texcolors/rgb565`, `gpu/commands/blend565` and `gpu/stencil/writemask` passed. The build, TypeScript checks and full unit suite passed.
- In a paired Chrome trace at 4× with the same local disc, grid snapshot and acceleration and steering input, the warm replay increased from 23.45 to 26.44 presented FPS and from 46.91 to 52.88 guest VBlanks/s. The benchmark excludes its first 120 VBlanks from warm throughput. The captures at the end of those fixed guest runs were byte-identical PNGs. The 256 × 16 canvas reads fell from 175 to 86 and the 256 × 256 reads from 174 to 87. The paired measurements had zero JavaScript dynarec compilations and zero Wasm failures.
- A separate production-bundle replay over 480 guest VBlanks measured 26.35 warm presented FPS and 52.70 guest VBlanks/s. The longest interval was 162 ms at startup. The Wasm compiler again reported zero JavaScript compilations or Wasm failures.

The remaining readback cost is visible every other presented frame. Guest reads that intersect the overlapping surfaces can still trigger a canvas probe or resolve a complete color snapshot. The title presents one image every two guest VBlanks, so full-speed emulation in this section would present approximately 30 game frames per second.

## Execution metadata

- Date: 2027-01-02 (CET)
- Provider: OpenAI Codex
- Model: Unavailable (not exposed by runtime)
