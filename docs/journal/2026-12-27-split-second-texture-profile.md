# Profile texture binding during Split/Second driving

## Verification

Chrome ran four eight-second replays of the Airport Terminal race at 1920 × 1088 from the same save and steering input. The first and last used xBRZ texture reconstruction, with reconstruction disabled in the middle two. xBRZ presented 21.9–22.3 FPS and the disabled runs presented 21.5–21.8 FPS. The guest advanced eight seconds in each run. These runs used the renderer with masked RGB565 destination reuse.

## Investigation notes

- An instrumented replay recorded about 670 draw batches and 58 WebGPU submissions per presented image. Preparing and encoding the batches took about 1.87 seconds of synchronous worker time within the eight-second window. Texture binding was the largest separately measured operation inside those batches at 0.57 seconds. The presentation call itself accounted for less than 20 milliseconds in the earlier replays.
- In a separate replay, texture cache lookups took 0.52 seconds across 98,918 calls. The texture-reconstruction cache took about 11 milliseconds. The per-submission texture cache sweep took about 26 milliseconds. Disabling xBRZ was tested because reconstruction runs in the same texture binding path. The measurements point to cache lookups and texture validation as the places to investigate.
- A finer trace measured 0.24 seconds in 2,161 texture updates and 0.15 seconds in 49,768 full texture comparisons, of which 45,578 matched. Texture layout keys accounted for about 27 milliseconds.
- Extending the current texture lifetime from 120 to 480 submissions raised the peak cache size from 269 to 376–377 entries. The alternating tests ran at 22.6–23.5 FPS with the original lifetime and 23.4–24.9 FPS with the longer lifetime. Cache lookup time per call stayed close across the four runs. The experiment ran only in the QA worker because these measurements do not establish a speedup for the additional retained textures.
- Split/Second remains in the slow category. These are inclusive CPU timings with instrumentation in the browser workers. They do not measure hardware execution time.

## Execution metadata

- Date 2026-12-27
- Provider OpenAI
- Model Unavailable (not exposed by runtime)
