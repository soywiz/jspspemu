# Preserve GPU texture fragments around CPU writes in FlatOut

## Change

A four-byte guest read of the RGBA8888 effect buffer leaves part of an overlapping RGB565 texture row in shared VRAM. The full-row collector then downloads the surviving GPU pixels to fill the rest of the row. The texture collector now keeps the complete RGB565 texels on either side of the gap in the original snapshot and uploads only the missing texels. The full-row fallback remains available for heavily fragmented rows and unsupported layouts.

An earlier prototype staged the native RGB565 rows for repeated guest word reads. A second version also allowed the GE handler to await the map at an active-list barrier. The warm readings were 53.63 and 53.29 guest VBlanks/s against a 53.61 control, so neither version was retained. A trace of the row-fragment prototype recorded 19 versus 90 short full-surface downloads and 8 versus 86 tall full-surface downloads. The 1 × 2 synchronous RGBA word probes increased from 90 to 163 and still cost about 2.7 seconds over 360 VBlanks.

## Verification

- The updated GPU regression checks an interior CPU word, a CPU word at the start of another row, and a complete CPU replacement row. The previous revision fails at the framebuffer download. The changed code matches all expected texels and uploads only the CPU replacements. All 44 direct GPU tests, the three PSP fixtures for RGB565, blending and stencil, the full unit suite and the build passed.
- At 4× with xBRZ, the previous revision measured 52.74 warm guest VBlanks/s. Two 480-VBlank runs of the bounded implementation measured 57.31 and 56.87 guest VBlanks/s, or 28.66 and 28.43 presented game FPS. The longest cold interval was 168.42 ms. The longest interval after the first 120 VBlanks was 50.07 ms. Every run presented 239 images, with no JavaScript dynarec compilations or Wasm failures.
- A separate pair without xBRZ measured 51.94 and 53.54 guest VBlanks/s before and after the fragment change. The same guest frame had a normalized image RMSE of 0.00019. The xBRZ pair had an RMSE of 0.00312, with the amplified difference concentrated around the lens flare and nearby surfaces. Visual review found no missing geometry or corrupted framebuffer regions in the captured section.

These runs cover the start of the first Single Race. The native-texture measurements and the remaining synchronous word probes leave room for further improvements. A full race and other tracks remain unverified.

## Execution metadata

- Date: 2027-01-02 (CET)
- Provider: OpenAI Codex
- Model: Unavailable (not exposed by runtime)
