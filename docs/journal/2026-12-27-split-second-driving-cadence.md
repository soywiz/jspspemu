# Profile Split/Second driving after the RGB565 copy fixes

## Verification

Replayed 8.5 seconds of the Airport Terminal race from guest time 158.859 seconds while accelerating and steering. The Chrome worker trace counted guest framebuffer calls, completed presentation and RGB565 row uploads.

| Render scale | Guest framebuffer calls | Host images | Host FPS | Time in row uploads |
| --- | ---: | ---: | ---: | ---: |
| 4× | 293 | 146 | 17.1 | 1.80 s |
| 2× | 403 | 201 | 23.5 | 1.25 s |
| 1× | 339 | 169 | 19.8 | 1.57 s |

During each trace, the game made about two framebuffer calls per presented image. Only two requests per run could not use the GPU-resident display image. Lowering the render scale from 4× to 2× improved the cadence of guest submissions. At 1× the rasterizer uses native texture triangle coverage and the cadence fell again.

## Investigation notes

- At 4× most RAM uploads restored three row ranges of a tightly packed 256-pixel RGB565 target: rows 0–127, 128–132 and 220–271. In a separate trace, approximately 1.09 of 2.74 seconds in uploads was spent resolving the source from guest memory. The 12-second replay with only copy counters presented about 19 FPS after the fixes.
- Restricting the destination scissor to the already clipped feedback rectangle produced 19.1 FPS in the same 12-second replay. Expanding each RGB565 CPU row only once and copying the repetitions produced 19.0 FPS. Uploading packed RGB565 directly and expanding it with the existing compute shader produced 18.8 FPS. The latter experiment still resolved the same guest memory before uploading. These experiments were reverted because the measured cadence did not improve.
- Split/Second remains in the slow category. Check which prior GPU snapshot or transfer owns the recurrent 256-pixel RGB565 row ranges before changing the upload path again.

## Execution metadata

- Date 2026-12-27
- Provider OpenAI
- Model Unavailable (not exposed by runtime)
