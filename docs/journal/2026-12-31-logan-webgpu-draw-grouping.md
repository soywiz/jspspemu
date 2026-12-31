# Measure GE draw grouping in the Logan’s Shadow deck fight

## Reproduction

Replayed the European deck checkpoint at guest vblank 6410 for 110 vblanks in headless WebKit. Used split CPU and GE workers, Wasm, native texture scaling, no post-processing, and 4× Apple WebGPU unless specified. The [deck profile](2026-12-31-logan-webkit-deck-profile.md) contains the input sequence and uninstrumented control rates.

## Draw grouping

About 55% of consecutive draws on the two main scene targets matched in pipeline, texture binding and raster state. The adjacent indexed-triangle pairs in a warm trace still carried different vertex or fragment parameters. Passing a per-draw parameter index through rebased triangle indices allowed the prototype to concatenate compatible runs and preserve draw order. It kept the same base-level bilinear filter and color and depth calculations for the selected mesh state.

The general grouped shader first failed WebGPU validation because its derivatives were in nonuniform control flow. Moving the needed projection derivatives before the branches and removing the general mip helper from this fixed-filter variant produced a valid shader. The test isolated the fast path to the neutral-bias, base-level bilinear mesh state. Other commands used the existing renderer.

| WebKit 4× variant | Warm presented FPS | Longest cold interval |
| --- | ---: | ---: |
| Control | 40.46–40.94 | 243 ms |
| Grouped draws with storage parameters | 39.18–39.73 | 257 ms |
| Grouped draws with storage parameters and fewer rebinding calls | 40.30–40.82 | 239 ms |
| Grouped draws with paged uniform parameters | 39.93–40.74 | 808 ms |
| Eight-draw WebGPU render bundles | 39.07–39.10 | 238 ms |

In one warm storage sample, 21,264 eligible draws became 2,843 indexed draw calls. The uniform version needed 3,924 calls in the corresponding sample, because a group sometimes crossed a parameter page. A separate prototype cached render bundles by exact pipeline, image, geometry and uniform offset sequence while setting scissor, stencil reference and blend constant on the active render pass. It hit more than 1,900 existing bundles in each sampled warm replay. The draw reduction and reuse did not improve steady-state throughput. The uniform variant also introduced a long first-launch interval. These prototypes stayed outside production. [WebGPU render bundles](https://www.w3.org/TR/2025/CRD-webgpu-20250522/#render-bundles)

## GPU timing

Fixed-interval timestamp sampling in the earlier report disproportionately observed the second of the two scene addresses. Sampling encoders with a seeded sequence captured both `0x04000000` and `0x04044000`. In two warm 4× profiles, sampled scene passes averaged 6.31–8.07 ms by address and replay. At 2× they averaged 3.08–3.84 ms. The two small targets averaged 0.22–0.25 ms at 4× and 0.14–0.16 ms at 2×. These are averages of sampled render passes, including cheaper passes, so the earlier median for heavy passes is a different statistic. Instrumentation reduced FPS at both scales.

A diagnostic variant removed texture sampling from the specialized lit shader and reached 42.86–43.47 FPS warm. Removing vertex lighting alone reached 41.65–41.97 FPS. Removing both reached 42.83–43.17 FPS. These deliberate visual changes quantify the limited upside of eliminating that work alone. They never entered production.

All timed replays presented 108 frames and reported zero JavaScript CPU recompilations and zero Wasm failures. This verifies the sampled scene and settings. The title still belongs in `5. slow`.

## Execution metadata

- Date — 2026-12-31
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
