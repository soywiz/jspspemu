# Reuse vertex snapshots when clipping state changes in Juiced 2

## Problem

In the first HIN race at 4×, the GPU worker spent more than half a second in the clip cache, clipping and its coarse plane tests during a 3.95-second profile. Vertex bytes matched on about 99,000 of 102,000 cache lookups. Only about 9,000 of those lookups could reuse the clipping result because the camera or other clipping inputs had changed. The worker copied the same vertex data again even when it already held an independent copy.

## Change

Reuse the saved vertex bytes after a byte-for-byte match. Recompute the result when the transform, indices, clip registers or topology differ. Borrowed input is still copied when the cache switches to recyclable GE storage. The next comparison can then detect changes even if the GE worker reuses the same address.

## Verification

- Restored slot 4 in Chrome with Wasm, WebGPU at 4× and xBRZ textures. Each run advanced 160 guest vblanks from 53756 and presented 159 frames. Across two alternating runs per build, warm copies fell from 112.48–112.89 MB to 1.91 MB. The control took 3.422–3.495 s warm and the trial took 3.329–3.482 s. The warm captures had matching fingerprints. Cold elapsed times overlapped at 3.880–4.036 s in controls and 3.893–4.014 s in the trial.
- The production WebGPU worker replayed the same checkpoint in 3.434 s warm, with the same final capture fingerprint and zero generated JavaScript regions. The race still runs below its original 60 FPS and stays in `5. slow`.
- The regression counted three copies on the old implementation and one on the new implementation across three transforms. It also checks the switch from borrowed input to recyclable GE storage and then changes a recycled vertex in place. The build, 1,218 unit tests, 12 serving tests, 258 focused GPU unit tests, 109 standalone WebGPU checks, and six PSP graphics fixtures with Wasm passed. The first fixture command passed a comma-separated path. Passing a separate selector for each fixture resolved the path error.

## Investigation notes

Comparing only the positions added at most 81 clipping result hits across a warm replay. The controlled time ranges overlapped and the copied bytes still exceeded 112 MB. A separate 1× control took 11.088 s warm. That configuration changes the draw path and cannot isolate the cost of pixel shading from other scale-dependent behavior.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
