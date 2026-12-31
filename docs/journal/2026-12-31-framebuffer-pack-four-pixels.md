# Pack four framebuffer pixels per WebGPU invocation

## Investigation

The WipEout Pure replay starts from the Vineta K grid with scripted race inputs, 4× rendering, xBRZ, and Wasm in a separate worker from the GE. In a timestamp trace of 200 VBlanks, the warm replay took 5.06 s. Recorded geometry passes accounted for 2,278 ms of GPU time, framebuffer packing for 582 ms, the two additive blur passes for 207 ms, and the canvas readback passes for 131 ms. These are GPU pass times. Host-side readback latency is measured separately.

- A prototype reused neighbouring texels within the grouped blur after checking the sprite-plane coefficients against the fixed-point sample grid. It matched 8,596,480 RGBA pixels in the recorded horizontal and vertical passes. Warm replay speed stayed within the control range. A diagnostic shader that suppressed the blur contribution reached 41.17 FPS against 39.59 FPS for that control. Those experiments pointed to work elsewhere in the frame.
- Packing two adjacent pixels per invocation reached 40.28 warm FPS in an initial trial. Four pixels reached 40.95 FPS alongside the 39.59 FPS control. With timestamp instrumentation, the first replay recorded 13,334 pack passes for both layouts. Their cumulative GPU time fell from 593.02 to 296.07 ms with four pixels per invocation.

## Change

The pack shader writes four adjacent native pixels per invocation for color and depth. Its dispatch covers up to 32 columns per workgroup. The shader preserves the native sample position, the 512-pixel row pitch, both alpha sources, and the native and expanded 16-bit pixel planes. The partial dispatch can round up to the nearest workgroup. Snapshot consumers retain the requested width and row range.

## Verification

- The new GPU regression dispatches a partial rectangle at 4× and checks the packed depth, RGBA8888 with both alpha sources, RGB565, RGBA5551, RGBA4444, and the untouched regions of all three planes. The old shader failed the wider dispatch contract. The changed shader passed in headless WebKit and Chrome.
- The first unit run caught assertions that still expected the old dispatch width. The narrow-target test now checks that 128 depth columns use four workgroups and 64 color columns use two.
- The final race screenshots varied even between control launches. The GPU regression uses identical inputs for pixel-level comparisons.
- Four alternating headless WebKit launches each replayed 300 VBlanks and presented 296 frames. Warm throughput improved from 39.20–39.44 FPS to 40.54–40.96 FPS. Warm p95 frame time fell from 29.02–29.64 ms to 28.02–28.04 ms. Cold throughput overlapped at 36.70–38.53 FPS for the control and 37.16–37.61 FPS for the candidate. The longest cold interval was around 130–136 ms across the launches. The replays recorded zero Wasm failures and zero JavaScript dynarec compilations.
- One paired headless Chrome run with the same renderer topology improved from 42.82 to 46.51 FPS on the first replay and from 47.84 to 49.60 FPS on the warm repeat.
- The production build, 1,783 unit tests, 14 local server tests, and all 149 tests in the focused Deno integration run passed. Five selected PSP graphics fixtures passed with both Wasm and the interpreter. The full Wasm integration run was still in progress at publication.
- WipEout Pure remains in `5. slow`. Native Safari remains unverified. Geometry still accounted for the largest share of the measured GPU passes.

## Execution metadata

- Date 2026-12-31
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
