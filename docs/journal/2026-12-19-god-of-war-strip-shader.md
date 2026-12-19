# Pull and cull clamped triangle strips in WebGPU

## Problem

Clipping still cost around 4 ms per Attica frame. About a third of the 1.58 million tested positions per second needed the full GE transform. Skipping the work entirely could expose triangles beyond the PSP guard band.

## Investigation and change

PPSSPP's GPU/Common/VertexShaderGenerator.cpp performs range checks after the near-plane test and can use hardware cull distances. WebGPU can instead read all three indices of a triangle from the existing geometry storage buffer. The vertex shader rejects a shared exterior plane, a failed guard band check or a degenerate connector. It reproduces strip parity and last-vertex flat shading. No additional buffer, compute dispatch or readback is needed in the player.

Use this path on long unweighted clamped strips in Fast mode. Leave precise mode, per-triangle feedback, software rasterization, skinning, through mode and short texture planes on their previous paths.

## Verification

- A Deno compute test failed on the missing function before implementation. It now runs the same WGSL as the vertex shader on connectors, odd triangles, crossings, guard band and far-plane cases with flat and smooth shading. The build, 276 unit tests, server checks and seven PSP clipping and bounding tests passed.
- A temporary comparison dispatched that WGSL on one out of every 67 eligible strips in the browser. All 1,104 sampled strips matched the CPU's visible nondegenerate triangle indices over ten seconds of combat.
- Two warmed six-second windows in the prototype averaged 45.8 and 48.7 presentations per second. An eight-second recording of the integrated change contained 363 ordered surface generations, with no duplicates, reversals or display fallbacks. Sampled images showed enemies, attacks, tutorial text and the HUD.

## Risks

GPU arithmetic near exact float24 boundaries may vary across adapters. The shader does more work per vertex, and the first encounter with a pipeline can stall compilation. A short capture cannot establish correctness for all levels.

## Execution metadata

- Date: 2026-12-19
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
