# Use GE float exponents to align viewport and texture values

## Investigation

Replayed the first European HIN race in Juiced 2 from guest vblank 12,495 through 12,735, loading the converted CHD. The replay holds Cross and steers at the same three points in each run. Both browsers ran with separate Wasm CPU, compiler and GE workers, 4× Apple WebGPU, xBRZ textures, a device pixel ratio of 1, and display post-processing off. Control and candidate used identical app and compiler bundles. Only the GE worker changed.

The first trial reused the combined matrix's exponents across triangle vertices and evaluated all four output rows. The paired game captures matched. In the warmed WebKit trace the sampled projection cost was 0.27–0.34 µs per call in controls and 0.33–0.36 µs in the trial. A second trial evaluated only X, Y and W. In an isolated headless WebKit worker running 124,800 projections per pass, its warm medians overlapped the controls at 22–25 ms versus 23 ms. Both matrix trials stayed outside the shipped build.

## Change

Read the exponent bits of normal GE floats to select the same power-of-two scale used by the viewport sum and texture-plane setup. Use the existing arithmetic for subnormal and non-finite inputs, and keep the generic texture-plane helper available for callers that supply doubles. The optimized WebGPU callers provide values already truncated to the GE's float24 format. The two scale tables occupy about 4 KiB.

In the isolated headless WebKit worker, 250,000 viewport additions and 250,000 texture planes ran in 15 ms in both warmed controls and 12 ms in both warmed candidates. The checksums agreed. The WebKit race showed overlapping draw and frame timings. In the Chromium race's sampled warm interval, viewport projection and texture-plane preparation went from 0.42 to 0.38 µs and 2.54 to 2.13 µs per call respectively. These nested timers overlap.

| Browser and run | Warm control FPS | Warm candidate FPS |
| --- | ---: | ---: |
| WebKit, normal | 47.99–51.36 | 47.74–48.64 |
| WebKit, instrumented turbo | 45.39–45.51 | 45.35–45.91 |
| Chromium, normal | 56.95 | 58.07 |
| Chromium, instrumented turbo | 52.08 | 52.42 |

The warm WebKit p95 at normal speed was 24.3–26.2 ms in the controls and 24.9–25.6 ms with the change. Every run presented 239 images with zero generated JavaScript regions and zero Wasm failures. All 12 paired freeze-frame comparisons matched pixel for pixel in the 1080 × 550 game crop. Sustained WebKit speed remains below 60 FPS in the measured race. Installed Safari was not tested in this comparison.

## Verification

The production build, 1,765 unit tests, 14 server checks, and 292 focused GPU cases passed. Seven PSP integration fixtures passed with each CPU backend, covering exact textures, homogeneous clipping, guard bands, XY culling, texture rotation, mipmaps, and triangle strips.

The arithmetic regression compares both paths at all 254 normal float32 exponents, signs, representative GE mantissas, signed zeros, subnormals, infinities and NaN. It failed with two logarithm calls in the compatible baseline and passed with the optimized path.

## Execution metadata

- Date `2026-12-31`
- Provider OpenAI
- Exact model `Unavailable (not exposed by runtime)`
