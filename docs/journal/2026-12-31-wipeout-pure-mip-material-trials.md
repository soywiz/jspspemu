# Profile the fogged mipmapped strips in WipEout Pure

## Reproduction

Ran the European Vineta K checkpoint at guest VBlank 4,283 on headless macOS WebKit and Chromium. Used 4× Apple WebGPU, xBRZ, Wasm, separate workers, presentation filters off and turbo. Held acceleration from VBlank 65 and began steering at VBlank 330 in the 360-VBlank runs. Each launch loaded the same state twice. A local integration run was intermittently using the GPU during these trials, so the recorded throughput describes these sessions and is not an idle-machine baseline.

## Findings

A draw-parameter trace in WebKit counted 8.41 million submitted indices for the common fogged strip state and 2.95 million for the same state with per-strip mip bias in the repeated run. Other commonly drawn strips enabled projected UVs or environment mapping. About 6.81 million of the counted indices in the two fogged groups shared the dominant material. It used three additional mip levels, linear minification and magnification, power-of-two mip rectangles, repeat in both directions, RGBA modulation and a greater-than depth test. Several related materials changed one wrap mode or the depth test, and some used an alpha test. These are index counts from the trace, not counts of shaded pixels or unique vertices.

| Experimental shader change, WebKit | Warm FPS | Cold longest interval | Window |
| --- | ---: | ---: | ---: |
| Production comparison for the mip trials | 51.00 | 121 ms | 300 VBlanks |
| Linear mip specialization for zero edge bias | 43.71 | 169 ms | 300 VBlanks |
| Linear mip specialization with power-of-two address masks | 42.35 | 173 ms | 300 VBlanks |
| Production controls around the color trial | 43.96–50.91 | 127–134 ms | 360 VBlanks |
| Modulated RGBA8888 specialization | 43.46–52.62 | 121–162 ms | 360 VBlanks |

The filter trials did not beat the production run. The two color trials spanned both control results. Their longest interval also varied. After the integration process exited, a further control–candidate–control sequence gave 50.51, 50.36 and 45.52 FPS warm. The corresponding longest cold intervals were 131, 150 and 171 ms. This comparison still did not establish a sustained gain, so the player keeps the existing exact fogged shader and its generic fallback. The replays presented 298 or 358 images for their respective windows and reported zero JavaScript dynarec compilations and zero Wasm failures. WipEout Pure stays in the slow category. Installed Safari and physical iPhone performance were outside this run.

A final normal-speed comparison with no concurrent integration run measured 45.79 FPS cold and 50.35 FPS warm in WebKit. Chromium measured 52.44 and 55.78 FPS. Both engines presented 356 of 360 frames in each pass. The longest interval was 125 ms cold and 32 ms warm in WebKit, and 162 ms cold and 32 ms warm in Chromium.

## Execution metadata

- Date 2026-12-31
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
