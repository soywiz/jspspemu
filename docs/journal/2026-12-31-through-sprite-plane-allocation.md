# Reuse through-sprite texture-plane setup

## Investigation

The grid checkpoint in WipEout Pure showed a cold throughput dip in earlier WebKit runs after additive sprite grouping landed. The additive module and pipeline submission together took 0.10 ms in two traced stock runs, and the pipeline was available after 8.16 and 11.66 ms. The longest interval occurred before that shader request. First-replay throughput varied from 36.36 to 38.10 FPS in those traces, while one run with grouping disabled reached 37.55 FPS. These measurements do not establish pipeline compilation as the dominant cost.

- A reduced shader source took 249 ms to become available on its first traced launch and reached 39.19 warm FPS. It offered no throughput advantage in that trial.
- Caching the exact inputs to additive grouping produced 1,128 hits and two misses. Time inside packing fell from 69.92 ms in the stock trace to 22.06 ms across both cache branches. End-to-end throughput stayed within the variation of the stock replays.
- About half the renderer fence promises had already settled when the renderer reached them. Skipping those already completed produced 39.11 warm FPS against 39.41 in the traced control. Producing one fence every two presented frames reached 38.64 FPS and increased the time spent waiting on the remaining fences in the first replay. The existing queue limits stay in use. A synchronous WebGPU canvas copy guarantees completion of the writes to that image. It does not by itself establish the completion of every unrelated queue operation. [WebGPU canvas image copy](https://gpuweb.github.io/gpuweb/#canvas-context)

## Change

The through-sprite texture-plane builder now reuses its four corner records, four possible corner orders and one GE triangle setup. Each sprite still computes its original plane using the same fixed-point setup and scale rules. It computes the texture dimension divisors once per batch. The output layout and shaders stay the same.

## Verification

- A Node benchmark checked all the words of 5,280 planes for short and floating-point rectangles across four texture sizes. In an alternating benchmark of 1,000 batches of 660 sprites, the old builder took 353–360 ms and the new builder took 235–237 ms. Both produced the same checksum.
- The instrumented WebKit replay measured a median of 0.32 ms per 660-sprite batch on the first replay before reuse and 0.18 ms after reuse. On the warm repeat, the medians were 0.30 and 0.14 ms.
- The regression checks that a reused setup produces the same rotated and upright planes after visiting a zero-area sprite.
- At 4× with xBRZ, the two candidate launches reached 38.39–38.58 FPS on the first replay and 39.42–39.43 FPS on the warm repeat. Controls ranged from 33.78 to 38.51 FPS on the first replay and from 38.04 to 39.45 FPS warm. The results show overlapping race throughput with lower allocation cost. All replays recorded zero JavaScript dynarec compilations and zero Wasm failures.
- The build, 1,783 unit tests and 14 local server tests passed. Seven WebKit and eight Chrome GPU cases passed, including additive sprites, pitch wrapping and xBRZ. Five selected PSP fixtures passed with both Wasm and the interpreter.
- WipEout Pure remains in `5. slow`. The timing run used headless WebKit. Native Safari remains unverified.

## Execution metadata

- Date 2026-12-31
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
