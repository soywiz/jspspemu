# Profile the cold opening of the WipEout Pulse race

## Reproduction

Restored the European Moa Therma White starting-grid checkpoint at guest VBlank 5,461 on headless macOS WebKit and Chromium. Used 4× Apple WebGPU, xBRZ, automatic worker selection, and the same acceleration and steering inputs as the [race verification](2026-12-31-wipeout-pulse-moa-therma-recheck.md). Each instrumented run records CPU compilation requests and replies, interpreted instructions and graphics work. The asynchronous intervals can overlap. They do not measure CPU time added together.

## Findings

The second VBlank was the longest interval in both engines. In the first timed WebKit trace it lasted 158 ms at normal speed and 188 ms in turbo, with roughly 231,000–236,000 interpreted instructions by the end of that interval. More than 40 compiler requests overlapped it. Individual WebKit requests spent a median of about 2 ms in the compiler worker. The first large WebKit GE render took 30–42 ms across separate traces and processed around 570 batches. In one detailed trace, the texture lookup, decoding and upload path accounted for about 14 ms of the render, including roughly 4 ms of measured CLUT4 and CLUT8 decode and CLUT4 unswizzling. The Chromium turbo trace recorded both an asynchronous pipeline compilation and a buffer map overlapping the second interval. Neither observation establishes the full cost of shader compilation.

The original checkpoint contained a 45 KiB recent-code profile from before the race. Its entries missed the most frequently interpreted region starts during the second VBlank. A separate local capture learned the actual first three VBlanks. Replacing only the optional profile with those learned regions retained all guest snapshot bytes and yielded a 226 KiB profile. In the detailed WebKit pair, interpreted instructions through VBlank two fell from about 231,000 to 192,000, and the first large GE render still took 34 ms.

| Engine and checkpoint profile | Longest cold interval | Time to VBlank 60 after resume | Restore before resume |
| --- | ---: | ---: | ---: |
| WebKit, original profile | 131–153 ms | 1,342–1,364 ms | 66–68 ms |
| WebKit, learned profile | 127–146 ms | 1,329–1,347 ms | 73–75 ms |
| Chromium, original profile | 109 ms | 1,070 ms | 134 ms |
| Chromium, learned profile | 106 ms | 1,057 ms | 134 ms |

A GE-only trial decoded complete, tightly packed swizzled CLUT4 textures directly from tiles and used a lookup table for large CLUT8 images. WebKit reached VBlank 60 at 1,455–1,468 ms, compared with 1,340–1,397 ms in the surrounding controls. The longest interval overlapped the control. That prototype stays outside production. All reported race passes showed live VBlank progress, zero JavaScript dynarec compilations, and zero Wasm failures. Further work needs to account for the remaining render setup and later race sections. Physical iPhone and installed Safari remain unverified in these comparisons.

## Execution metadata

- Date 2026-12-31
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
