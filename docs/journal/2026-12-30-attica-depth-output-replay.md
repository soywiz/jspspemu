# Verify the Attica fight at three WebKit render scales

## Reproduction

Restored the European disc checkpoint in the playable Attica fight at guest vblank 45,041. Each pass replayed the same input for 600 guest vblanks in headless WebKit with Apple WebGPU and dedicated Wasm. Used native-size textures and disabled FSR, FXAA and frame generation. Ran the browser measurements after the integration tests ended.

| Scale | First pass FPS | Warm FPS | Longest guest vblank interval, first pass | Longest guest vblank interval, warm |
| --- | ---: | ---: | ---: | ---: |
| 1× | 55.48 | 59.44 | 335 ms | 34 ms |
| 2× | 55.14 | 58.03 | 327 ms | 36 ms |
| 4× | 47.07 | 49.59 | 322 ms | 45 ms |

The warm samples presented 596, 582 and 498 frames respectively over approximately 10 seconds at each scale. None of the new dithered-mesh pipelines from the Logan’s Shadow change compiled in this replay. The large first-pass gap appeared at all three scales. See the [earlier CPU trace](2026-12-30-chains-of-olympus-webkit-4x-attica.md) for phase timings.

## Depth output trial

In the existing tagged 4× timestamp sample, 631 of 2,088 draws used an always-passing hardware depth test and left the depth attachment unchanged. A scratch shader omitted the fragment depth output for pipeline states with both of those properties. It retained the original fragment color logic and the GE depth-range discard. This tested whether eliminating an unused output improved those passes.

The candidate presented at 38.34 FPS on the first pass and 49.51 FPS when repeated. A closing production control reached 47.35 and 49.68 FPS. The candidate had a similar longest initial guest vblank interval (312 ms vs. 313 ms in the closing control), while presenting 87 fewer frames across the full first pass. The measured result leaves the optimization outside the production renderer.

The replays reported zero Wasm failures or JavaScript dynarec compilations, with no browser crashes or GPU validation errors. The test scope is the Attica fight in headless WebKit. It leaves sustained 60 FPS at 4× and the first-pass hitch open.

## Execution metadata

- Date — 2026-12-30
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
