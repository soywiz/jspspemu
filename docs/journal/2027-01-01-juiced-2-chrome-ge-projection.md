# Compare GE preparation costs in the first HIN race

## Reproduction

Used `65f5de60`, Apple WebGPU, xBRZ, and split CPU and GE workers in Chrome. Restored the European HIN checkpoint at VBlank 12,495 from a fresh browser context for each run. Wasm compiled on demand and reported zero failures or generated JavaScript regions. The measured cold threshold is an individual interval below 250 ms. Steady throughput uses actual presentations and excludes the first 60 guest VBlanks.

## Renderer trials

| Variant, 4× | Steady FPS | Longest cold interval |
| --- | ---: | ---: |
| Vertex read controls | 55.96–56.02 | 225.87–232.53 ms |
| Read aligned integer positions directly and mask float24 bits before decoding | 55.05–55.63 | 223.99–228.18 ms |
| Projection and pipeline controls | 53.22–55.00 | 236.15–245.00 ms |
| Reuse exact matrix exponent preparation for texture-plane positions | 52.48–54.60 | 240.48–249.41 ms |
| Defer optional linear mesh compilation until 32 presentations | 53.36–54.38 | 244.88–255.00 ms |
| Color target controls | 55.25–56.79 | 229.19–260.72 ms |
| Calculate the color target once per draw | 55.42–55.87 | 230.41–233.37 ms |
| Also reuse the existing target descriptor on an exact match | 53.99–54.35 | 228.35–234.06 ms |

Across nine 65,536-call batches in the matrix probe, 521,464 calls received the same projection, view and world matrices as the renderer already held. No draw changed only the world translation. A synthetic test of 98,304 projected positions per pass verified identical projection checksums and visible counts with the cached transform. The steady synthetic saving did not carry over to the game.

All six color-target crops matched, as did the projection reuse crops and their controls. Two render comparisons ended with a different animation frame in one control or trial. Those frames do not establish pixel equivalence. One color-target trial presented 358 images. The other replays presented 359. The timing ranges and controls give no reason to ship these variants. A summary parser initially selected the entire window list and failed after the replays. Reading the first window from the saved reports recovered all measurements.

## CPU comparison

Two explicitly selected JavaScript dynarec runs reached 54.26–55.43 steady FPS. Wasm reached 53.76–54.87 FPS in the adjacent runs. The JavaScript runs hit 704.58–713.87 ms opening intervals, compared with 230.72–244.17 ms using Wasm. All four runs presented 359 frames. The JavaScript and Wasm end frames showed different gear and opponent positions at the same guest VBlank. The interpreted reference timed out before reaching the end of the 360-vblank replay. This comparison checks throughput and does not establish exact CPU-engine equivalence.

## Execution metadata

- Date `2027-01-01`
- Provider OpenAI
- Exact model `Unavailable (not exposed by runtime)`
