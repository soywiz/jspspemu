# Reuse masked RGB565 destination copies between draw batches

## Problem

At 4× in Split/Second's Airport Terminal race, consecutive projected triangle batches copied the same RGB565 destination region. The batches used the same write mask and had blending disabled. A Chrome trace found up to six such batches in a row.

## Change

Reuse the destination copy when the next draw reads the same preserved bits inside the copied rectangle. Take a new copy after other RGB writes, a framebuffer restore, a mask change, or a request for pixels beyond that rectangle. The renderer only enables reuse for RGB565 triangle draws that use the destination for color masking.

## Verification

- The new WebGPU regression produced five copies on the previous code. The revised code produces four and matches every compared pixel. The fixture exercises an intervening RGB write, a mask change and an expanded copy rectangle.
- All 69 WebGPU edge tests, 688 unit tests and 12 server tests passed. The PSP autotests for RGB565 blending and stencil write masks passed.
- Four eight-second Chrome replays alternated reuse off, on, on, and off. Each run restored the same driving state at guest time 158.859 s and replayed the same steering and acceleration input at 4×. Copies fell from 51.4–51.5 to 32.7–32.9 per presented image. Copied area fell from 2.89–2.90 million to 1.69–1.70 million pixels per image.
- Presentation ranged from 22.1 to 23.9 FPS with reuse off and 23.0 to 24.4 FPS with it on. The guest advanced eight seconds in each run. The overlapping FPS ranges establish a reduction in GPU copy work. Split/Second remains in the slow category.

## Execution metadata

- Date 2026-12-27
- Provider OpenAI
- Model Unavailable (not exposed by runtime)
