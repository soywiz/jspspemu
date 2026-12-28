# Compare direct WebGPU geometry uploads in Spider-Man 3

## Investigation

Profiled the combat save at 4× in Chromium. The replay restored slot 1 and held the same attack input over vblanks 8818–8944. The geometry probe, including save restoration and the lead-in, recorded about 287 MB of vertices and 107 MB of indices. Every vertex view and about 95 MB of index views still referenced the original draw-list buffer. No vertex range was repeated within a list. Geometry uploads took 127 ms and uniform uploads took 83 ms in this instrumented run.

The renderer already pulls vertices and some triangle strips from GPU storage. It collects views in `Commands.load` and uploads each occupied range in bulk. The prototype let draws address the incoming vertex and index bytes directly after a single upload of the list prefix. It staged generated data and unaligned views as before. A second variant uploaded raw vertices directly and kept staging all indices. Both used the same shaders and primitive rules.

## Verification

- The first comparison used an incorrect anchor in the test harness and loaded the baseline worker for the candidate. Corrected the anchor and required the candidate to report bytes actually uploaded by the direct path before collecting timings.
- In the corrected ABBA comparison, cold medians for staging and direct uploads of vertices and indices were 3288 and 3219 ms. Warm medians were 3070 and 3041 ms. All eight replays recorded 378 enqueues, 156 presentations and identical image captures.
- Alternated all three paths after warming the same worker. Median replay time was 2877 ms for staging, 2907 ms for direct vertices and indices, and 2903 ms for direct vertices alone. Compared only replays with 156 presentations. One vertex-only sample presented 155 and showed a different final image. All matching samples had identical captures.
- Warm geometry uploads used about 432 MB in 860 writes with staging, 441 MB in 1297 writes with direct vertices and indices, and 434 MB in 1548 writes with direct vertices alone. The extra writes and unused bytes reduced the benefit of removing the copy. The staged path remains in use.

These measurements cover one combat scene on one WebGPU device. They do not measure a compute pass that transforms vertices or expands primitives on the GPU.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
