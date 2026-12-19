# Round transformed points once

## Problem

The existing PSP screenshot test `gpu/primitives/points` placed the two normalized 16-bit blue points at (13, 19) and (15, 19) instead of (14, 20) and (16, 20). That left two gaps and two extra pixels. The baseline had the same error before the shared-edge work.

## Change

Only triangles now run through the vertex shader's edge truncation step. Projected points use their own nearest-subpixel rounding before choosing a pixel center. The previous truncation discarded the fraction needed by that round.

## Verification

The existing regression failed with four different pixels before the change. Instrumenting the readback identified all four locations. With the fix, the build, 293 unit tests, server check and ten PSP cases passed, including exact lines, points, lines, strips, triangle fans and three clipping fixtures. The screenshot only covers the standard viewport and positive W.

## Execution metadata

- Date: 2026-12-19
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
