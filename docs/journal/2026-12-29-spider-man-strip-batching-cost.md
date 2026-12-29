# Measure triplet batching with unchanged strip topology

## Investigation

Spider-Man 3 combat remained below 60 FPS at 4× after extending the Wasm dispatch budget. The previous triangle-list experiment changed batch boundaries. This trial preserved strip topology, index parity, batch boundaries and continuation state. It reserved the index space once for a run of consecutive three-vertex strips and wrote the same degenerate connectors and sequential indices. A separate trial delayed the renderer lookup until after rejecting primitive shapes that cannot use the screen-tile path.

## Verification

Chrome ran both trials and the published build at normal speed with xBRZ textures. Of 18 windows, 17 matched all 126 presentations, 378 enqueues and the final canvas fingerprint. The remaining warm control window differed and was excluded. There were no browser faults.

| Variant | Median first restore | Median subsequent restore |
|---|---:|---:|
| Published | 2.281 s | 2.169 s |
| Consecutive triplet indices | 2.312 s | 2.180 s |
| Deferred screen-tile lookup | 2.281 s | 2.162 s |

Both timings overlap the control range. Neither prototype was retained. The published build averaged about 58 FPS in the matched warm replay. The game remains in `5. slow`.

## Execution metadata

- Date 2026-12-29
- Provider OpenAI
- Model Unavailable (not exposed by runtime)
