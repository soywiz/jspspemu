# Reduce texture-plane allocation in the Juiced 2 race

## Investigation

Replayed the first European HIN race from guest vblank 12,495 with Wasm, separate CPU and GE workers, WebGPU, xBRZ, and no display post-processing. The sampled warm WebKit runs reached 38.08 FPS at 4× and 38.48 FPS at 1×. Both spent most of the measured GE rendering time preparing and encoding draws. At 4×, texture-plane preparation took an estimated 289 ms within 2.24 s in draw preparation, and asynchronous submission calls explicitly awaited by the renderer accounted for about 4 ms above the capture threshold. CPU-side draw waits overlap this work.

## Change

Reuse the renderer's three-point scratch array across texture-plane setups. Compute the perspective components directly from each vertex and store them on the point already used for connected-primitive reuse. Keep the GE truncation, scaling, coverage rules, and independently owned output planes. The renderer still produces separate expansion records for exact coverage.

## Verification

The texture-plane regression observed 12 distinct input arrays in the old renderer and one in the new renderer. It also checks strip vertex reuse, equality with triangle-list output, exact coverage, and the independence of earlier planes after recalculation. The focused GPU suite passed 291 tests.

A Node 25.8 differential test matched all 4,096 planes from 2,048 generated setups covering projected normals, explicit UVs, native and scaled coverage, triangle lists, fans and strips. Alternating warmed samples of 60,000 projected setups had medians of roughly 218–219 ms before and 177–178 ms afterward.

In 4× turbo replays, the sampled warm cost per texture-plane call fell from 3.46 to 2.76 µs in WebKit and from 2.86 to 2.37 µs in Chromium. The timings are estimates from sampling one call in 32 and include the existing diagnostic overhead. Images in the game area were pixel-identical in the paired first and repeat captures.

The renderer comparison used 240 guest vblanks per replay. Every pass presented 239 images, with zero generated JavaScript regions and zero Wasm failures. All 12 paired first and repeat captures matched at 4×.

| Browser and run | Warm control FPS | Warm candidate FPS |
| --- | ---: | ---: |
| WebKit, three normal-speed pairs | 44.79–46.71 | 45.37–47.38 |
| WebKit, instrumented turbo | 41.61 | 43.10 |
| Chromium, one normal-speed pair | 56.64 | 57.68 |
| Chromium, instrumented turbo | 47.35 | 51.27 |

Normal-speed intervals and throughput varied between browser launches. The longest warm WebKit intervals at normal speed ranged from 37 to 41 ms in controls and 38 to 46 ms in candidate runs. The sampled CPU work and synthetic comparison establish the smaller preparation cost. The race still runs below 60 FPS in the measured WebKit route. Installed Safari remains outside these headless measurements.

The browser comparisons used `a0ec384c` as their base. The production build on `a8d02bad` passed 1,748 unit tests and 14 server checks. Seven PSP graphics fixtures passed on both Wasm and the interpreter, covering planes, texturing, transform, near clipping, texture rotation, mipmaps, and strips.

## Execution metadata

- Date `2026-12-30`
- Provider OpenAI
- Exact model `Unavailable (not exposed by runtime)`
