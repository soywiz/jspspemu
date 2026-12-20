# Batch small indexed meshes in Hajime no Ippo Portable

## Problem

The Japanese disc reached Exhibition from a cold boot. In the first round against Miyata, the GE turned every indexed PRIM into a separate draw even when only the index address and vertex count changed. The main thread spent about half its time waiting for list sync. The same slowdown occurred after restoring test slot 4.

## Change

The Fast WebGPU path now combines short indexed strips and complete triangle lists for skinned models. Resolve each index relative to its own vertex window, restart the winding for each strip and keep the original guest primitive for continuation. Register pending color and depth writes before another PRIM can sample them. The usual state changes and render barriers still split draws.

For rigid geometry, limit grouping to depth-tested, directly textured 3D strips with normals, linear filtering and no active mip levels. The larger meshes can then use hardware interpolation at elevated render scales. Precise mode and native scale retain separate draws.

[PPSSPP](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/GPU/Common/DrawEngineCommon.cpp#L1489) tracks lower and upper index bounds and checks primitive compatibility. [Jpcsp](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/graphics/VideoEngine.java#L2788) also checks successive draws for compatible index use.

## Measurement

Restored the same gym scene in slot 4, Fast at 2×, with no input during guest seconds 244–264.

| Measurement | Before | After |
| --- | ---: | ---: |
| Presentations per second | 15.96 | 28.88 |
| Emulated clock speed | 94.7% | 98.5% |
| WebGPU draws per presentation | 2,009 | 179 |
| Main thread list wait per second | 504 ms | 254 ms |

Excluding VRAM textures reached only 18.5 FPS. Tracking pending writes let the skinned draws use VRAM safely and reached about 25 FPS. Limiting rigid draws to 16 triangles retained more software texture planes but reached 27.3 FPS. Allowing all textured meshes gave 29.1 FPS, too little extra to justify including 2D effects or point sampling.

| Before | After |
| --- | --- |
| ![Ippo and Miyata at the start of the round](images/2026-12-20-ippo-indexed-meshes/before.png) | ![Same ring and fighters with batched geometry](images/2026-12-20-ippo-indexed-meshes/after.png) |

Both captures show presentation 10 at 960 × 544. Hardware interpolation changes some filtered texels in the gym. Root mean square error was 0.15–0.17% of full scale across presentations 3, 10, 55, 130 and 270. Animation timing can also vary between runs. Even the unmodified control differed slightly at presentation 130.

## Verification

The regression initially saw nine batches instead of six. It now checks 8-, 16- and 32-bit indices, changed vertex bases, strip parity, incomplete triangles, continuation, culling and through mode. A second test verifies that sampling the active render target forces a submission and that disabling depth or bilinear filtering preserves separate rigid strips. Build, server check, 349 unit tests, 21 PSP graphics cases and 26 standalone WebGPU checks passed.

In the production build I restored the round, closed the distance, threw punches, backed away and paused and resumed play at 27–28 FPS. Moved the disc from `0. no-boot` to `ingame`. Story mode, other arenas and sustained 30 FPS throughout a match remain unverified.

## Execution metadata

- Date: 2026-12-20
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
