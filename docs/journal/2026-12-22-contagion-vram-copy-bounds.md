# Bound nearest VRAM copies in Coded Arms Contagion

## Problem

The tutorial at 4× kept the PSP clock running but presented only 47 frames in 3.027 seconds. Texture reads forced 492 canvas downloads, including small glow passes and full display buffers. The triangle grid extends to Y = 288, but the inclusive scissor stops at 271. Several blur passes translate 34 source rows by one or two pixels. Their nominal 256 or 512 row extents can overlap another render target.

## Investigation and change

A trial limiting the GPU view alone improved the scene to 49 presentations in 2.501 seconds. The RAM fallback still fetched the whole texture when no snapshot owned the requested rows. In fast mode, [OptimizedBatch](../../src/core/gpu/gpu_vertex.ts) now checks the vertices of clamped, linear-layout nearest copies. For identity triangles, clip the bound to the drawing region. For axis-aligned sprite copies, check the translation per pair. Use the same bound on both paths. Filtered, indexed-vertex, transformed and scaled geometry keep the existing sampling rules.

## Verification and limits

- The regression initially requested 1,048,576 bytes instead of 557,056. It covers clipping, a changed vertex, offset rectangles, filtering and fast mode disabled. Build, 589 unit tests, 11 server tests, 75 WebGPU tests and 16 PSP graphics cases passed.
- Restored slot 3 in Chrome with JS dynarec and both workers at 1920 × 1088. Measured 113 frames in 3.871 seconds, 232 vblanks and 226 canvas reads. Walking into the first radio conversation gave 127 presentations in 4.757 seconds. The two remaining reads per presentation come from restoring a clipped target and a four-byte CPU probe. The optimization has no intended visual change.

## Execution metadata

- Date — 2026-12-22
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
