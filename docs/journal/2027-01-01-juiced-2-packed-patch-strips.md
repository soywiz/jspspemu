# Reuse the WebGPU strip clipper for projected patch grids

## Investigation

- Repeating the texture byte comparison with 16 or 32 unrolled words overlapped the stock worker. Comparing eight bytes at a time through `Float64Array`, with raw checks for zeros and NaNs, slowed the race to 51.31–51.82 FPS after the first 60 VBlanks. Nearby stock replays reached 53.34–53.81 FPS.
- Adding native triangle-list pulling to the GE shader reached 58.79 FPS at 3×. The first run of one shader configuration stalled for 1.17 s. A separate asynchronously created list pipeline also had a 611 ms first-run gap. Later runs were faster, but those first-use results ruled out shipping either new shader configuration in this change.

## Change

Pack connected triangles from intersecting projected patches into index strips and use the existing WebGPU strip clipper. Preserve winding, draw order and the provoking vertex across degenerate connectors. Reject the packing attempt if it encounters an invalid index or cannot save at least one quarter of the indices. Keep the CPU path for smaller lists, feedback, precise blending, software rasterization and stencil cases that need isolated draws. This change uses the existing shader source and WebGPU pipeline families.

The production build, all 1,828 unit tests, 15 isolated server checks and six PSP patch, triangle and clipping fixtures passed on both Wasm and the interpreter. The standalone WebGPU test confirmed the same visible triangles with flat and interpolated shading. A differential harness recovered the original triangle order and provoking vertices in all 11,597 packed cases from 12,000 generated inputs. The remaining cases stayed on the list path.

## Chrome verification

The paired runs began at guest VBlank 12,915 of the first HIN race, with xBRZ, split workers and demand-only Wasm. Each run used a fresh Chrome context. The local checkpoint provides guest state without compilation hints.

| Replays | Control FPS after the first 60 VBlanks | Updated FPS after the first 60 VBlanks | Updated longest interval |
| --- | ---: | ---: | ---: |
| 240 VBlanks at 3×, three alternating pairs | 53.14–53.62 | 56.27–56.62 | 183.11–185.74 ms |
| 600 VBlanks at 3×, one pair | 57.58 | 58.68 | 184.97 ms |
| 240 VBlanks at 1× | — | 55.55 | 184.28 ms |
| 240 VBlanks at 4× | — | 55.86 | 187.43 ms |

The 240-VBlank replays each presented 239 images, and the longer replays each presented 599. The measured updates reported zero JavaScript dynarec compilations and zero Wasm failures. In the three 3× pairs, the final captures differed at 28 of 691,200 pixels, with a maximum per-channel difference of five on an eight-bit scale. The densest one-second windows still reached 53–54 FPS at 3×.

A second pair replayed the Driver 76 street scene at 4×. Both runs presented 238 images across 240 guest VBlanks. After the first 60 VBlanks, the control reached 59.15 FPS and the update reached 59.92 FPS. The updated peak interval was 136.18 ms. The final images differed at 547 pixels and by at most nine levels per color channel.

## Execution metadata

- Date `2027-01-01`
- Provider OpenAI
- Exact model `Unavailable (not exposed by runtime)`
