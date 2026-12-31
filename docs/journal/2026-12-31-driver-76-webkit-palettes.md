# Verify Driver 76 at 4× and compare palette reuse in WebKit

## Reproduction

The old slot 4 checkpoint was not available as a standalone file. Opened the verified European CHD in isolated headless Chromium, created a local profile, and drove the car in the first street. The profile keyboard accepted a visible J. Saved a new local replay checkpoint at guest vblank 9,626. Cross accelerated the car and the speedometer responded. The CHD and checkpoint stayed outside Git.

Replayed vblanks 9,626–9,986 with acceleration and five steering inputs. Both engines used the Apple WebGPU adapter, xBRZ, dedicated Wasm CPU, compiler and GE workers, and no display post-processing. The browser reported a 2,048 × 1,088 canvas backing at 4× and 512 × 272 at 1×. The backing includes the 512-pixel PSP pitch. The visible game image is 1,920 × 1,088 at 4×. All passes presented 358 frames with zero generated JavaScript regions and zero Wasm failures.

## Results

| Warm replay | Published FPS | Cached palette word views FPS |
| --- | ---: | ---: |
| Headless WebKit, 4× | 51.94–52.98 | 52.82–52.91 |
| Headless WebKit, 1× | 53.80 | 54.28 |
| Headless Chromium, 4× | 62.69 | 62.45 |
| Headless WebKit, 4× instrumented turbo | 50.17–50.24 | 50.20–50.53 |

These short samples ran while the published compiler's integration suite continued in a separate process. The limited change at 1× leaves a substantial resolution-independent cost in this scene. Warm 4× WebKit traces sampled about 740,000–800,000 CLUT loads in the complete 500 ms buckets within each replay. Keeping a word view on each existing palette reduced the estimated warm CLUT cost from 0.348–0.367 µs to 0.277–0.281 µs per call. End-to-end throughput stayed within the control spread.

An isolated WebKit worker ran 290,000 palette loads per pass and alternated 64- and 1,024-byte loads with occasional changes to the last word. On normal and shared memory, cached word views took about 161–168 ms in warmed passes, and caching just the byte prefix took about 145–151 ms. The published implementation ran in about 90–97 ms. The checksums agreed. Caching either kind of view was discarded because it regressed this workload.

Comparing the palette prefix without altering the map value layout restored the synthetic benchmark to about 90–97 ms. The two instrumented WebKit controls gave 51.22 and 51.90 warm FPS, and the two range-comparison trials gave 51.89 and 50.66. Grouping data-cache tags by set also showed no stable gain. Neither change entered production.

## Verification

The cached-word experiment passed 293 focused GPU unit cases, the full unit suite and all seven selected PSP CLUT, exact-texture, mipmap and data-cache fixtures with each CPU backend. An initial run treated the CLUT folder name as a test selector. The retry selected its four fixture names individually. The warm captures showed the car moving down the street while traffic and some pixels varied between launches. This route remains below 60 FPS in WebKit. Installed Safari was not used.

## Execution metadata

- Date `2026-12-31`
- Provider OpenAI
- Exact model `Unavailable (not exposed by runtime)`
