# Reject projected patches outside a common GE clip plane

## Problem

After [retaining the patch working set](2026-12-23-pursuit-force-patch-capacity.md), slot 4 in the first Pursuit Force Extreme Justice chase reached 9.5–10 FPS at 4×. The per-slot clip cache rarely found the same input as batches changed order. Of 66,470 dense patch calls in one trace, 58,714 discarded every triangle after examining the vertex buffer.

## Change

The patch cache stores a single object-space bounding box over the final tessellated float24 positions. This costs 24 bytes per projected triangle mesh, accounted for in the cache limit. Both local and packed batch transfers carry the box. Through-mode patches bypass it. A control-point box alone would ignore the rounding in the GE curve evaluation.

After updating the carried UV and normal, the WebGPU driver tests the maximum of each homogeneous plane over the box. It skips a draw only when every point is strictly outside a common plane with a margin for GE rounding. Ambiguous results take the existing path. See PPSSPP ee224a78 GPU/Software/Clipper.cpp OutsideMask and Jpcsp 00ac4d6d VideoEngine.java drawBezier and drawCurvedSurface for the separation between mesh generation and projection.

## Verification and risks

- Before wiring the bounds, both the mesh and batch transfer tests failed. The build, 648 unit tests, 12 player/server tests and 14 PSP primitive cases passed. Tests cover all six planes, negative coefficients, changing W, contact, rounding, NaN and through mode.
- In an instrumented Chrome replay, running the original clipper alongside the new test discarded every index on all 92,190 early rejections. With that diagnostic removed, the 4× replay measured 17.4 and 18.0 FPS in 4.1 and 4.2 second windows. No visual change was intended.
- The chase remains below 30 FPS. Synchronous framebuffer reads accounted for roughly 30% of the GE profile. Moving meshes may pay for new boxes without reusing them.

## Execution metadata

- Date — 2026-12-23
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
