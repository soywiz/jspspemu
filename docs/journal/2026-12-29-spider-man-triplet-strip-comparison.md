# Compare batches of three-vertex strips as triangle lists

## Investigation

The [GE strip census](2026-12-29-spider-man-ge-strip-indices.md) found long runs of unindexed three-vertex strips in the Spider-Man 3 combat checkpoint. An isolated prototype grouped adjacent three-vertex commands into triangle lists. Each guest strip supplied one triangle and retained its last two vertices for `KEEP_PREVIOUS`. It left mixed-length strips on their existing path.

## Verification

- Chromium alternated four launches of the published strip writer and the prototype at 4× with xBRZ and turbo. Each of the 12 windows produced 378 enqueues, 126 timed presentations and the same final canvas fingerprint. Warm control windows took 2.47–2.60 s and prototype windows took 2.58–2.76 s. Warm enqueue time increased from 475–496 ms to 568–594 ms.
- A follow-up counted the geometry the renderer received. Matching second loads reduced submitted indices from 25.95 million to 23.56 million including the lead-in, while increasing batches from 172,746 to 200,297 and calls to the clipping cache from 1,785 to 26,369. The new batches split runs at the first longer strip. Triangle lists also use the existing CPU clipping path where suitable strips can pull and clip vertices on the GPU. [WebGPU draw selection](../../src/core/gpu/webgpu/driver.ts)
- The prototype was discarded. The measurements favor reducing index work while retaining strip topology and batch boundaries.

## Execution metadata

- Date: 2026-12-29
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
