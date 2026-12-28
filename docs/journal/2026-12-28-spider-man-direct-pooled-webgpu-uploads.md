# Compare direct writes into reused WebGPU upload buffers

## Investigation

The [WebGPU staging pool](2026-12-28-spider-man-webgpu-upload-pool.md) already reuses mapped source buffers after the GPU queue finishes copying their data. The prototype wrote geometry and per-draw uniforms into two regions of the mapped buffer during command encoding. It estimated their capacities from incoming vertex and index bytes and the number of draws. If a region filled, the prototype could return to the existing CPU arrays.

## Verification

The Chromium comparison alternated two direct-write layouts with the current pool at 4× and xBRZ. Each of six launches replayed the same input from the Spider-Man 3 combat snapshot over vblanks 8818–8944. All 12 windows produced 378 enqueues, 156 presentations including lead-in, and matching captures.

| Upload path | First-load median | Second-load median |
| --- | ---: | ---: |
| Current staging pool | 2,839 ms | 2,590 ms |
| Direct writes with the tighter uniform estimate | 2,847 ms | 2,590 ms |
| Direct writes with the larger uniform estimate | 2,832 ms | 2,567 ms |

The larger estimate reserved roughly 820–825 MB across the second load, about 254 MB beyond the bytes written directly. The paired warm measurements varied from 2,537 to 2,597 ms. The smaller result did not justify the staging partition and additional geometry and uniform lifetimes, so the existing pool remains in use.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
