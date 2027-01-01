# Keep the narrow RGB565 blur bound at 3×

## Problem

The first HIN race in Juiced 2 submitted far more WebGPU work at 3× than at 2× or 4×. Disabling xBRZ left the 3× slowdown within the control range. Changing the submission fence grouping also left steady throughput at about 37 FPS. Both trials stayed outside the renderer.

The GE's narrow RGB565 sprite path accounts for the two linear filter taps and for the final texture row when repeat addressing wraps. The entry guard excluded 3× before testing that path. As a result, conservative texture ranges appeared to overlap the adjacent blur surface and repeatedly split its rendering.

## Change

Enable the existing RGB565 footprint at 3×. Keep the 2× and 4× validation for the separate full-screen tile paths, whose footprints depend on their sampling coordinates.

## Chrome verification

Restored the European HIN checkpoint at VBlank 12,495 in fresh Chrome contexts with Apple WebGPU, xBRZ, dedicated GE and Wasm compiler workers, and post-processing off. All runs used demand-only Wasm, generated zero JavaScript regions, and reported zero Wasm failures.

| 240-vblank replay at 3× | Whole replay FPS | FPS after the first 60 VBlanks | Longest VBlank interval |
| --- | ---: | ---: | ---: |
| Prior renderer | 33.28–35.74 | 35.55–38.35 | 231.33–238.13 ms |
| Corrected renderer | 48.99–51.65 | 54.04–57.30 | 225.06–241.47 ms |

Each timed replay presented 239 images. The four 880 × 440 game crops matched pixel for pixel at the final VBlank. A separate traced pair counted 15,014 WebGPU submissions in the last 180 guest VBlanks before the change and 2,349 afterward. Submissions to the 256-pixel-wide surfaces fell from 14,505 to 1,800.

Over 600 guest VBlanks, the corrected build presented 599 images at 51.96 FPS, compared with two 3× controls at 35.05–35.28 FPS. Its maximum gap was 226.01 ms. After the opening 120 VBlanks, its successive 120-vblank segments measured 59.67, 56.54, 51.84 and 48.29 FPS. The late slowdown remains and also occurs in the 2× and 4× controls.

## Regression coverage

The existing RGB565 test checks all four supported scales with clamp and repeat addressing. It exercises a filter that stays within its source, a filter that reaches the adjacent target, a wrapped row that overlaps the target, and a pending write immediately beyond the wrapped row. The original source failed the new 3× clamp assertion. Three unrelated HTTPS cases also failed in that temporary test bundle. All 1,824 unit tests and 15 server tests passed using the standard repository command on the corrected build.

The production web build passed. Six PSP graphics fixtures passed on both Wasm and the interpreter. The fixtures cover RGB565 decoding, render-target copies, overlapping transfers, texture rotation, stencil write masks and rectangles.

## Execution metadata

- Date `2027-01-01`
- Provider OpenAI
- Exact model `Unavailable (not exposed by runtime)`
