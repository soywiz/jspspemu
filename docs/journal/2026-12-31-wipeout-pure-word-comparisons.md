# Reduce byte comparison work in WipEout Pure's GE worker

## Investigation

Replayed the European Vineta K grid checkpoint from guest vblank 4,283 on `6add990f`, using the local CHD, Wasm, separate GE and CPU workers, and presentation filters off. Native-texture turbo runs at 1× and 4× sustained 54.3 and 49.4 FPS in headless WebKit. Chromium sustained 62.5 and 56.5 FPS. All runs presented 298 images in 300 guest vblanks.

A separate WebKit 4× warm trace sampled about three seconds of the same race. In that window the CPU spent 1,232 ms in ordered halfword reads at `0x04130380`. The GE spent 933 ms in synchronous canvas read regions. The windows overlap renderer work. Sampled Wasm emission took about 8 ms. This identifies the main remaining wait in this replay.

The trace also estimated 121 ms in exact byte comparisons of cached textures, palettes, and geometry. A separate size sample captured 3,360 comparisons, all word-aligned, with 3,264 matching. The common sizes were 1,024, 64, 256, 128 and 2,048 bytes. The sample also included 70 matching 65,536-byte comparisons. Sampling by call sequence may correlate with a game's draw order.

## Change

Compare eight aligned words per loop iteration. Bitwise OR preserves every differing bit, and the original scalar checks handle the remaining words, trailing bytes and unaligned views. The cache still validates the exact bytes.

In fresh browser workers, a synthetic replay used the sampled sizes and results, with mismatches placed at the start, middle or end. The control and both unrolled candidates produced identical results. Typical warmed pass times in WebKit were 87 ms on the control, 53 ms with four words and 46–48 ms with eight. Chromium measured 98.6–98.7, 89.8–90.0 and 80.2–80.3 ms, respectively. A separate pair of instrumented race windows estimated 145 ms of comparison work over 185,901 calls in the control and 88 ms over 194,459 calls with the change. The trace's warm frame rates were 47.6 and 49.4 FPS. The sample adds profiler overhead and the windows contained different draw counts.

## Verification

The production build, all 1,821 unit tests, 15 serving checks and seven PSP fixtures in each of Wasm and the interpreter passed. The added byte test covers every position around word-group boundaries, unaligned views, trailing bytes and shared buffers. Omitting the eighth word caused the test to miss the changed byte at offset 28. The final focused utility run also exercised two simultaneous differences in the same bit position of different words.

The main 4×, native-texture turbo comparison alternated two controls and two candidates per browser for 360 vblanks. The candidate changed only the GE worker. Each pass presented 358 images and reported zero JavaScript dynarec compilations and zero Wasm failures.

| Browser and run | Control FPS | Candidate FPS |
| --- | ---: | ---: |
| WebKit, first restore | 45.08–45.54 | 44.58–45.59 |
| WebKit, repeats | 51.02–52.20 | 48.78–52.78 |
| Chromium, first restore | 52.46–52.80 | 52.53–52.67 |
| Chromium, repeats | 44.93–56.08 | 55.36–55.71 |

The warm ranges overlap. The Chromium control contained one slow repeat at 44.93 FPS. Both first WebKit comparison pairs matched pixel for pixel in the game crop. Warm animated captures varied, including between controls. The deterministic byte and texture fixtures check correctness independently of animation timing.

A final 420-vblank WebKit replay at normal speed and 4× with xBRZ presented 416 images on both builds. The control reached 45.58 FPS cold and 51.70 warm. The production candidate reached 45.66 and 51.24 FPS. Their longest cold intervals were 126.96 and 147.42 ms. Both recorded zero JavaScript dynarec compilations and zero Wasm failures.

The profile server from an older trial could not report the active workers. Using the current instrumentation confirmed a separate GE worker in the replay. The measured race segment remains below 60 FPS at 4×. The tests used desktop WebKit and Chromium.

## Execution metadata

- Date 2026-12-31
- Provider OpenAI Codex
- Exact model `Unavailable (not exposed by runtime)`
