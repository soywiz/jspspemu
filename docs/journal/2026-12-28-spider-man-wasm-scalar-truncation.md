# Measure scalar truncation inside WebAssembly

## Investigation

Spider-Man 3 entered JavaScript 1,691,170 times for `trunc.w.s` during the 126-vblank combat replay at 4×. The trace counted 1,648,967 fractional operands and 42,203 integral operands. Every operand fit in a signed word. The inexact exception was disabled in this window. A prototype truncated in-range values with Wasm instructions and shared the FCR31 exception word with JavaScript for the duration of a worker dispatch. The existing helper handled NaNs and out-of-range operands.

## Verification

- The regression failed before native emission and passed in the prototype. The focused suite passed all 54 tests. The new comparison covered aliased operations in branch delay slots, both signed bounds, denormals, both signs of NaN, infinity, exception enables and pre-existing sticky flags.
- An isolated Node.js benchmark of six million truncations took a median of 85 ms with the helper and 67 ms inline. The benchmark checked the resulting registers and exception bits.
- Across two balanced Chromium comparisons of the same combat window, the cold median increased from 3155 to 3169 ms. The warm median moved from 2949 to 2947 ms. The 15 samples with matching presentation counts ended with identical captures. One baseline run presented one frame fewer and was excluded.
- The conversion and shared status changes were discarded. Their small isolated gain did not produce a repeatable scene-wide improvement. The follow-up measured [matrix operations](2026-12-28-spider-man-wasm-matrix-products.md), which spend more time inside each helper.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
