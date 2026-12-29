# Grow WebGPU raster indices on demand

## Investigation

Restored the opening Infected street at 4× in isolated Chromium using the Wasm compiler worker. Two traces with eager Wasm compilation measured 48–57 ms for the first `drawSync` round trip. The GE worker spent 47–56 ms working before it entered the handler, then replied within 1 ms. The first submission prepared 513 batches in about 40 ms on that worker. Nested timings attributed about 12 ms to texture binding and 4.4 ms to texture planes. An asynchronous map overlapped the GE work and did not hold this draw.

The slowest single batch used the projected triangle path. Its first request for sequential indices contained zero vertices because projection discarded the triangles. The renderer still populated 278,528 index values through a `Uint32Array.from` callback, allocating about 1.06 MiB on the first frame.

## Change

Grow the sequential scratch array to the requested point count and reuse it for smaller draws. Use geometric growth up to the existing raster limit and fill the new array directly. The old array remains valid while a caller still holds a view.

## Verification

Restored the same save in fresh browsers at 4× in old, updated, updated, old order. The worker used the production build and each control restored the original index initializer. Each sample displayed 119 images in 120 vblanks with zero JavaScript regions.

| Chromium configuration and path | First index request | Second vblank interval |
| --- | ---: | ---: |
| Default, previous | 7.38–7.52 ms | 82.0–84.0 ms |
| Default, updated | 0.025–0.030 ms | 76.5–76.9 ms |
| Eager Wasm diagnostic, previous | 7.23–8.31 ms | 76.4–80.6 ms |
| Eager Wasm diagnostic, updated | 0.030–0.040 ms | 71.8–75.2 ms |

One eager control later recorded a 1.51-second interval outside the first-frame comparison. Each pair of final canvas captures using Chromium defaults matched below the 25-pixel band occupied by the animated player overlay, which also varied between runs of the same build. An eager pair matched over the entire capture.

The new unit regression fails with the previous full-size first allocation and passes with incremental growth. It also checks the previous view, index order and reuse after the buffer grows. The web build, 1,464 unit tests, 14 local server tests and six GPU integration fixtures each on Wasm and the interpreter passed. The fixtures cover near clipping, lines, texture planes, points, triangles and triangle strips. The remaining cold delay and later missions keep Infected in `ingame`.

## Execution metadata

- Date 2026-12-29
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
