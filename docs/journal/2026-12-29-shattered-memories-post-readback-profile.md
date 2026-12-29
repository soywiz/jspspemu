# Profile Silent Hill after the native RGB565 readback

## Rendering during turns

Replayed the street save with the [native RGB565 readback](2026-12-29-shattered-memories-native-pitched-readback.md), Wasm, xBRZ textures, and repeated analog turns. The 960-vblank measurement averaged 58.93 FPS at 4× and 59.95 FPS at 1×. The longest interval after the lead-in was 26.3 ms at 4× and 22.2 ms at 1×.

A bounded WebGPU capture sampled 1,024 passes after vblank 865. At 4×, the draw passes for `0x04170000` and `0x0404C000` totaled 255.4 ms across about 23 frames. At 1×, the corresponding passes took 124.5 ms across about 24 frames. Native snapshot packing on those targets took 25.2 ms across the 4× capture. Presentation took 20.3 ms and xBRZ texture passes took 12.8 ms. The two main draw targets account for most of the sampled GPU time at 4×. The timestamp capture ran while the interpreter integration suite was also running.

A prototype continued interpreting GE commands after the packed-color copy was submitted, then waited for the map at `TRXKICK`. Two alternating 960-frame runs at 4× measured 57.77–57.83 FPS with the later wait and 58.58–58.72 FPS with the wait at submission. Each run staged 1,017 of 1,019 transfers and presented every measured frame. The later wait added scheduling work and regressed this route.

A fragment shader trial omitted the depth output when depth testing always passes and depth writes are disabled. The two 4× runs averaged 58.13 and 58.98 FPS, with 58.59 and 58.71 FPS in the controls. The first variant run hit a 207 ms interval during the measured route. The longest control interval was 27 ms. The throughput ranges overlapped and the new interval made this variant unsuitable for the current renderer.

## Waiting for profile compilation before resuming

Two alternating Chromium comparisons added either 45 or 100 ms of waiting while the Wasm compiler worker could finish the resume profile. The controls' longest initial intervals varied from 99 to 159 ms. The 45 ms variant measured 100–103 ms with a request-to-vblank-120 time of 2.399–2.412 s, overlapping the controls' 2.352–2.409 s. Warm reload intervals rose from 52–54 ms to about 61 ms. The 100 ms variant produced a 112–133 ms first interval cold and about 117 ms warm. All variants generated zero JavaScript dynarec regions and reported zero Wasm compilation failures.

## Execution metadata

- Date 2026-12-29
- Provider OpenAI
- Model Unavailable (not exposed by runtime)
