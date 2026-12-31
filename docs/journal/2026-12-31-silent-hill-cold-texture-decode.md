# Reduce CPU texture decoding on the first Silent Hill draws

## Investigation

The portable Wasm profile in the Silent Hill Shattered Memories (ULES01352) street save leaves a long interval at the second vblank. Replaying the same save in headless WebKit at 4× gave 131 and 132 ms peaks with 24 speculative compiler batches. Limits of 4, 8 and 48 batches gave 133, 129 and 129 ms. Rechecking installed entrypoints before submitting each optional batch gave 132 ms. The trace found 404 shared entrypoints between 5,882 optional and 20,902 demand entries across the full replay. These results did not justify changing the compiler admission limit.

Disabling xBRZ gave a 130 ms peak and 51 FPS, compared with about 132 ms and 48 FPS with xBRZ. Rendering at 1× gave a 136 ms peak and 56 FPS. The early WebGPU trace showed submissions of 14, 58 and 270 draw batches taking about 16, 14 and 25 ms, with a 24 ms queue completion wait that overlapped later drawing. The first detailed probe redeclared a timer binding when combined with the barrier probe. Renaming its local binding fixed the harness. A finer trace recorded about 15 ms in texture decoding before the second vblank, including two 512 × 256 CLUT32 images and a 512 × 512 RGBA8888 image. No synchronous render-pipeline creation call in the same interval exceeded 0.2 ms in that trace. The call timings exclude shader work that the browser may do after the API returns.

## Change

Read naturally aligned, complete CLUT32 sources through a little-endian typed array and apply the same shift, mask, palette start, bank and opacity per index. Preserve DataView reads for unaligned input, incomplete input and big-endian hosts. Compute the RGBA8888 opacity mask once for the image. An instrumented replay spent 4.1 ms decoding the three large images, down from 6.1 ms in the initial trace. This measurement is from two runs and includes host scheduling variance.

A WebKit worker benchmark used the functions extracted from both bundles. Ten fresh workers per implementation and format each decoded 32 synthetic 512 × 256 images. The median for CLUT32 decreased from 18 to 7 ms and the median for opaque RGBA8888 decreased from 5 to 3 ms, with matching checksums. The runner required the installed WebKit `2412` executable because Playwright targeted a newer revision. The initial extraction omitted the old RGBA helper. Including it allowed the baseline to run.

## Verification

The new unit case verifies pixel values with and without alpha for aligned and unaligned sources. It reported eight per-texel DataView reads before the change and zero afterward on the test host. The web build and all 1,780 unit cases passed. The sandbox denied a loopback port to one local server case. All 14 local server cases passed with loopback access. Five PSP fixtures for CLUT shifts and masks, texture modulation, mipmapping and render-target depalettization passed with Wasm and again with the interpreter.

## Browser replays

Each pair replayed the same 140 vblanks at 4× from the portable street save with xBRZ, Wasm, separate CPU and GE workers, and presentation filters off. The control used the previous GPU worker with the otherwise identical build. All runs presented 137 images and reported zero JavaScript dynarec compilations and zero Wasm compilation failures.

| Browser and run | First peak | Time to vblank 60 | Repeat FPS |
| --- | ---: | ---: | ---: |
| WebKit control A | 150 ms | 1,399 ms | 50.89–51.54 |
| WebKit change A | 130 ms | 1,382 ms | 50.97–51.07 |
| WebKit control B | 130 ms | 1,378 ms | 50.99–51.34 |
| WebKit change B | 132 ms | 1,381 ms | 50.34–51.03 |
| Chromium control | 140 ms | 1,241 ms | 58.97–59.00 |
| Chromium change | 138 ms | 1,240 ms | 58.97–59.00 |

The test found a faster decoder and no consistent change in the first peak or sustained frame rate. The six WebKit output pairs and the two Chromium repeat outputs matched pixel for pixel. Two additional cold Chromium launches had 139–140 ms peaks. Cold captures differed by 101,743 pixels between the two launches of the unchanged Chromium control and by 101,743–112,279 pixels in the cross-build pairs. Installed Safari and later areas remain unverified. Silent Hill stays in `5. slow`.

## Execution metadata

- Date 2026-12-31
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
