# Share bilinear texture addresses across taps

## Problem

Driver 76 slows below 60 FPS during the 4× driving replay. The GE shader wraps or clamps X and Y independently for each of the four taps in every bilinear sample.

## Change

Resolve a pair of adjacent texel positions on each axis, then combine the two pairs into the four texture loads. The clamp and power-of-two repeat cases address both positions together. For other repeat periods, one signed remainder locates the first texel and a seam check locates the next. The four-bit weights and byte truncation after each interpolation axis follow the PSP filter.

## Measurements

Replayed slot 4 in muted headless Chrome on Apple WebGPU at 4× with xBRZ textures and the Wasm CPU backend. Every timing window covered 480 guest vblanks after a 60-vblank lead-in and presented 479 frames. The GPU pass total includes the lead-in. Each comparison bracketed the shader builds with two runs of the original shader.

| Warm comparison | Original GPU pass time | Shared addresses GPU pass time | Original slowest 120 vblanks | Shared addresses slowest 120 vblanks |
| --- | ---: | ---: | ---: | ---: |
| First | 6.387–6.950 s | 6.069 s | 2.234–2.328 s | 2.197 s |
| Second | 6.483–6.524 s | 6.299 s | 2.157–2.181 s | 2.128 s |
| Final build | 6.532–6.548 s | 6.357 s | 2.125–2.178 s | 2.149 s |

Across the comparisons, warm wall time was 7.850–8.286 s for the original shader and 7.892–8.209 s with shared addresses. The GPU work fell consistently. The wall-time ranges overlap and the slowest windows still exceeded two seconds. In the final turbo test, the shared addresses used 6.340 s of GPU passes in 7.968 s of wall time. The controls used 6.476–6.496 s of GPU passes in 7.824–7.891 s of wall time.

The shader experiment that converted sampled UNORM bytes with multiply-add and quantized interpolated colors directly to bytes recorded 6.318 s of GPU passes in the first comparison and 6.461 s in the second. Testing the conversions separately produced 6.380 s for the UNORM load change and 6.649 s for the interpolated color change in the second comparison. Combining both conversions with the shared addresses yielded 6.484 s in the first comparison, compared with 6.069 s for the shared addresses alone.

Another experiment used texture gathers on contiguous groups of four texels and retained explicit loads at wrap and clamp boundaries. The first prototype needed an explicit conversion of the coordinate vector to floating point to pass WGSL validation. After that correction, the gather path used 6.442 s of GPU passes in the warm run and 6.359 s in turbo. The shared-address shader used 6.357 s and 6.340 s in the same comparison. [WGSL texture gather](https://www.w3.org/TR/WGSL/#texture-gather)

The final-build recording from a seeded browser profile showed a 1.272 s first-restore peak for the new shader and 223–244 ms for the controls. A separate replay used four isolated profiles from the same seed with their graphics caches cleared. Over the first 60 vblanks after restore, the longest intervals were 220–222 ms for the change and 270–296 ms for the controls. Each measured 120-vblank window after that lead-in presented 120 frames.

## Verification

The WebGPU seam regression draws the four corners of a 3×5 region located within a larger texture. It checks the exact filtered color for repeat, clamp and both mixed modes. A numerical check matched both addresses against independent wrapping across 278,528 pairs, including coordinates on either side of positive and negative seams and sizes 1 through 8,192.

The web build, 1,404 unit tests, 12 serving tests and 173 integration and standalone tests in the Wasm run passed. A separate Wasm run passed all 12 filtering and texture fixtures. The browser replays recorded zero generated JavaScript regions, Wasm failures or GPU timestamp errors. Driver 76 remains in the slow category.

## Execution metadata

- Date `2026-12-29`
- Provider OpenAI
- Model `Unavailable (not exposed by runtime)`
