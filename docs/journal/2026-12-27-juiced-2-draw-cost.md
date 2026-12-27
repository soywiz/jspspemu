# Profile Juiced 2 after reducing blur submissions

## Measurement

With the RGB565 footprint fix active, the first HIN race submits 19 WebGPU command buffers per displayed frame and encodes about 2,050 draw calls. A trace of 84 frames recorded about 1,870 GE draw batches per frame. The main scene arrives in transfers with roughly 1,340 batches. A large share of the remaining worker time is spent preparing or recording the geometry draws. A separate 3.5-second trace saw no mapped framebuffer reads and spent about 20 ms awaiting preceding queue fences.

## Experiments

- Joining large textured strips across changes to the cull direction removed about 55 draw calls per frame. A unit probe verified that inserting a degenerate connector with the correct parity preserves the visible face and the GE provoking vertex. Alternating slot 4 replays at 4× measured 38.4 FPS with the existing path and 38.1 FPS with those strips joined. The new merge was discarded.
- A compact key for cached stencil pipelines measured 38.4 FPS with the existing key and 39.1 FPS with the prototype. The second sample improved by only 0.2 FPS. This was too small to justify an additional pipeline key layout.

The race stays in the slow group. The trace narrows further investigation to the larger geometry transfers and their material and texture changes.

## Execution metadata

- Date — 2026-12-27
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
