# Measure hardware-assisted PSP bilinear filtering on WebKit

## Problem

The [Logan’s Shadow deck profile](2026-12-31-logan-webkit-deck-profile.md) isolated the scene pass as the major cost at 4×. The frequently drawn textured meshes use PSP bilinear filtering. That filter applies four-bit weights and truncates each channel after the horizontal pass and again after the vertical pass.

## Trials

A prototype used two GPU linear samples with the vertical coordinate at the center of each contributing row. It recovered the horizontal weighted numerator, truncated it to a byte and performed the vertical step with the existing integer lerp. The path was confined to the lit mesh specialization, repeating in both directions across a full power-of-two texture. Other filter and address modes kept their existing code.

An isolated WebGPU test evaluated all 65,536 pairs of byte values at each of the 16 horizontal fractions. It checked the pair and its inverse in all four channels. All 1,048,576 combinations recovered the exact numerator and truncated byte on the tested Apple adapter in both Playwright WebKit and Chromium. This verifies a sampled GPU and texture layout. WebGPU leaves filtering to the implementation. [WGSL texture sampling](https://www.w3.org/TR/2026/CRD-WGSL-20260825/#texturesamplelevel)

| WebKit 4× variant | Warm presented FPS | Longest cold interval |
| --- | ---: | ---: |
| General and specialized production pipelines | 40.86–41.49 | 244 ms |
| Hardware horizontal filter, first launch | 41.09–41.89 | 790 ms |
| Hardware horizontal filter, repeat launch | 39.90–40.22 | 250 ms |
| Check each hardware sample against the existing filter | 40.31–40.60 | 793 ms |
| Reuse the projected reciprocal across the vertex position, depth and UV calculations | 40.85–41.87 | 248 and 787 ms |
| General production pipeline only | 39.33–39.69 | 240 ms |

Each run advanced 110 guest vblanks from the same deck checkpoint, presented 108 frames, and reported zero JavaScript CPU recompilations and zero Wasm failures. Variants with new shader source could incur a much longer interval on their first launch. The OS shader cache was uncontrolled. The two captures from the unmodified repeat varied by 31% of the game crop, so these captures do not establish renderer parity.

The hardware filter and projection changes stayed experimental. Their warm throughput overlapped the control. Using only the general pipeline reduced warm throughput, so the existing lit mesh specializations remain enabled.

A separate turbo replay of the unmodified player presented 108 frames in the same 110-vblank window. The warm rates were 41.30 FPS at 4× and 53.21 FPS at 2×, within or below the earlier normal-mode samples. Removing the normal pacing limit did not recover 60 FPS in this fight. There was one warm turbo sample per scale.

## Execution metadata

- Date — 2026-12-31
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
