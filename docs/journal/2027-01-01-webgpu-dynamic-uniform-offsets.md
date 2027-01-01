# Reuse the WebGPU dynamic uniform offset

## Profile and change

Two dense 60-VBlank windows of the first HIN race on `aa077327` spent 62 ms of sampled GE worker time in `setBindGroup`. Draw preparation accounted for 1,301 ms of inclusive samples. The Wasm compiler worker was idle for 2,530 ms of the 2,558 ms window. These samples cover parallel activity.

Reuse a one-element unsigned array for the dynamic uniform offset and bind it through WebGPU's typed-array overload. The renderer writes the current aligned byte offset before recording each draw. This removes a JavaScript array allocation and sequence conversion per draw while keeping the uniform layout and shader programs.

Reusing target descriptions, pooling texture-plane samples, moving projected patch rejection ahead of blend state, caching matrix uniform writes and reusing views of recycled register pages produced overlapping results. Reading raw patch controls instead of comparing the decoded controls regressed the post-startup rate to 53.13–53.75 FPS from 56.74–57.55 FPS. Reusing the constant through-mode texture divisor also overlapped adjacent controls. In one comparison at each lower scale, the first dense window reached 53.88 FPS at 2× and 52.35 FPS at 1×.

## Verification

The regression fails with the previous Commands implementation. It verifies that consecutive draws bind the same typed view at the expected offsets for unlit, environment-mapped and skinned geometry. The production build, all 1,830 unit tests and 15 server checks passed. Eight PSP primitive, clipping and mipmap fixtures passed separately on Wasm and the interpreter.

Chrome replays started from the local checkpoint at guest VBlank 12,915 with separate CPU and GE workers, xBRZ and demand-only Wasm. Each run used a fresh browser context and the snapshot carried no compilation hints.

| Juiced 2 replay | Control FPS after the first 60 VBlanks | Updated FPS after the first 60 VBlanks | Updated longest interval |
| --- | ---: | ---: | ---: |
| 240 VBlanks at 3×, three alternating pairs | 56.69–57.26 | 57.66–57.97 | 183.08–186.46 ms |
| 240 VBlanks at 4×, one pair | 56.52 | 57.25 | 183.84 ms |
| 600 VBlanks at 3×, one pair | 58.96 | 59.18 | 184.67 ms |

The first dense 60-VBlank window after startup reached 54.94–55.25 FPS in the short 3× comparisons, up from 53.94–54.56. In the 4× comparison it reached 54.62 FPS, up from 53.69. Every short replay presented 239 images and both longer runs presented 599. The final images matched byte for byte within each comparison. JavaScript dynarec compilations and Wasm compilation failures both remained at zero.

The Driver 76 street replay at 4× reached 59.53 FPS after startup against 59.29 FPS on its adjacent control. Both runs presented 238 images across 240 guest VBlanks. The longest interval was 137.33 ms. The final image differed from its control by 6,030 pixels, with a maximum per-channel difference of nine. Two earlier stock repeats of this route differed by 5,605 pixels with the same maximum per-channel difference.

## Execution metadata

- Date `2027-01-01`
- Provider OpenAI
- Exact model `Unavailable (not exposed by runtime)`
