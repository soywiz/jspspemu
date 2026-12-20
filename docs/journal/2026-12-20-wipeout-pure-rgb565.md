# Avoid destination reads for dithered RGB565 overwrites

## Problem and investigation

WipEout Pure (Europe) reached Vineta K but slowed down even on the starting grid. A two-byte CPU depth read through the VRAM mirror exposed a GPU queue stall. Downloads took about 388 ms per second in one sample. Copying the packed snapshot directly to a mapped WebGPU buffer in the worker still produced the same periodic dips to 9 FPS. That experiment reached 16.24 FPS and 62.4% emulated speed. It was discarded.

The render trace showed roughly 5,000 framebuffer copies per second. Most came from triangle strips on a 128-wide RGB565 target with dithering enabled. Each copy ended the render pass even though the game requested fixed white source and black destination factors with addition. PPSSPP's `GPU/Common/GPUStateUtils.cpp` (cde820ca) also disables blending for this pair. Jpcsp's `VideoEngine.java` (00ac4d6d) normalizes these fixed RGB channels to one and zero.

## Change

In fast 16-bit mode the WebGPU driver sends an unmasked RGB565 overwrite through its unblended path. The integer source term is exactly the original channel for every value from 0 to 255. Dithering and final 5/6/5 expansion still happen in the shader. Other factors, operations, non-copy logic and protected bits retain their existing handling. Precise mode keeps the original implementation for comparison.

## Verification

Loaded isolated slot 5 with FEISAR at Vineta K, Vector class, 2× WebGPU, no input, and compared the samples between guest seconds 324 and 342. The instrumented baseline averaged 15.89 FPS at 60.9% emulated speed. The overwrite test averaged 25.11 FPS at 94.4%. Feedback fell to about 52 calls per second. The CPU still reads the depth buffer.

| Before | After |
| --- | --- |
| ![FEISAR and opponents at the starting grid with per-triangle copies](images/2026-12-20-wipeout-pure-rgb565/before.png) | ![Same starting grid with the RGB565 overwrite path](images/2026-12-20-wipeout-pure-rgb565/after.png) |

These are presentation 3 from the same save. The moving scene varies slightly with timing even on repeat runs. A deterministic WebGPU test checks all 256 gray levels against precise output and counts actual feedback copies. It failed with one unwanted copy before the change, then passed with zero. The test also checks near-miss factors, subtract, masks and logic operations. The build, 335 unit tests, server check, nine PSP graphics tests and all 11 standalone WebGPU edge tests passed. Other tracks and devices may have different bottlenecks.

## Execution metadata

- Date: 2026-12-20
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
