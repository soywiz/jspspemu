# Profile the first Logan’s Shadow fight on WebKit

## Reproduction

Booted the European release (UCES00710), created a test profile in a fresh browser context, and saved on the first playable turret deck at guest vblank 6410. The portable state was kept locally and restored from the same file for each run. Each replay advanced 110 guest vblanks, held the fire button for the first 93, and added rightward analog input of 0.23 from vblank 20 through 63. Texture scaling and post-processing were off. At 4× the visible area was 1920 × 1088 with DPR 1.

| Engine and render scale | CPU and GE placement | Warm presented FPS | Presented frames |
| --- | --- | --- | --- |
| WebKit 4× | Separate workers | 40.75, 41.43 | 108, 108 |
| WebKit 2× | Separate workers | 54.46, 57.00 | 108, 108 |
| Chromium 4× | Separate workers | 43.52, 43.70 | 108, 108 |
| WebKit 4× | Same worker | 13.38, 14.23 | 58, 93 |

These runs recorded zero JavaScript CPU regions and zero Wasm failures. In the first split WebKit 4× launch the longest vblank interval was 597 ms. Later launches on the same host measured about 231–243 ms in the most comparable cold runs, and the two initial warm runs peaked at 38–41 ms. Cold launches used fresh emulator instances. The host’s shader cache was uncontrolled.

## Findings

In a warm WebKit 4× trace, 190 host GE list status queries in the nonblocking PSP Peek mode took a combined 794 ms. The same trace had 200 GPU buffer maps and 101 queue fences that took at least 12 ms each. These requests overlapped, so their durations cannot be summed as frame time. At 2× only six Peek queries, three maps, and three fences took at least 12 ms. Two synchronous region downloads took 4.4 ms combined at 4×. The scale dependence and the identical presentation count in the two split configurations implicate GPU work and the time it takes to make its results visible to GE clients. List status timings include time spent waiting for that work.

A separate WebGPU timestamp probe sampled every eighth command encoder. Across the two warm runs, the sampled GE draw passes totaled 658–661 ms at 4× and 318–334 ms at 2×. The sampled snapshot compute passes totaled 13–14 ms at 4× and 18–20 ms at 2×. The instrumented runs dropped to 37–37.5 and 48 FPS respectively. The queries add queue work, and the measurements cover sampled passes only. The draw passes explain considerably more of the scale-dependent cost than the compute work that packs VRAM snapshots.

A second timestamp run also recorded each pass’s GE target and draw count. At 4×, about 592 of 641 sampled draw milliseconds came from the main scene at VRAM address `0x04044000`. Its median pass was 11.82 ms at 4× and 5.94 ms at 2×, and it typically contained hundreds of draw batches. The one-batch passes at `0x040D4000` had a median of 0.27 ms at 4× and 0.16 ms at 2×. Most scene passes had more batches with the lit, textured and depth-writing `0x308D0` state than with any other single state. This identifies the expensive render pass without assigning all of its time to one shader.

This uses a different checkpoint from the [earlier depth profile](2026-12-28-logan-depth-wait-profile.md). That run established a GPU depth dependency later in the fight. The new run does not isolate a single depth read or shader as the cause of the 4× limit.

## Trials

- A shared GE completion table resolved eight warm status reads directly and measured 41.06 FPS against a 41.40 FPS control. Running other guest threads during the Peek wait presented only 54 of 110 vblanks at 29.27 FPS. A synchronous ordered query produced 10,179 polls and 29.35 FPS. Allowing a bounded GPU submission group to span display flips measured 40.73 FPS.
- The most frequent lit, dithered states used bilinear filtering on pulled strips and indexed mesh draws. Specializing their filter, neutral mip bias, and color quantization separately left warm results between 40.88 and 42.45 FPS. The last sampler control ranged from 41.07 to 41.75 FPS. An integer fog variant also incurred a 791 ms cold interval in one launch. These trials showed no repeatable throughput gain that justified new pipelines.
- Conservative strip culling measured 41.12–41.25 FPS against 40.97–41.13 FPS. As a diagnostic bound, bypassing native strip coverage checks measured 41.49–42.18 FPS and would not preserve PSP rasterization. Early fragment rejection using a cached conservative depth bound measured 40.30–40.88 FPS against 41.02–41.37 FPS.

- Read-only stencil attachments measured 40.98–41.50 FPS. Allowing read-only depth attachments as well measured 40.63–41.11 FPS against the 41.22–41.52 FPS control. All three kept 108 presentations and recorded no WebGPU errors. The experiment removed unnecessary attachment writes where possible but could split a pass when a later draw needed to write. [WebGPU depth and stencil attachment rules](https://www.w3.org/TR/2025/CRD-webgpu-20250522/#dictdef-gpurenderpassdepthstencilattachment)

The game stays in `5. slow`. The current worker placement and rendering code stay in use. The measurements cover one combat scene with default timing and post-processing disabled. Later scenes may have different costs.

## Execution metadata

- Date — 2026-12-31
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
