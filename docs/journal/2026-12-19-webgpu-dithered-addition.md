# Use host addition for a dithered RGB565 pass in fast mode

## Problem

After eliminating feedback for protected RGB, the WipEout Pulse starting grid still issued around 2,866 copies per second of a 256 × 256 region. The remaining triangles added a fixed fraction of the source to the unmodified destination with dithering enabled.

## Change

Allow native blending for RGB565 with ADD, two fixed factors and a white destination factor in fast mode. This reuses the 5551 approximation that dithers the source before blending and retains host precision. Exact output dithering, other RGB565 dithered equations and bit masking still use feedback. This can change low bits in effects that accumulate across draws.

## Verification

The new regression initially got no native component. It now checks the source constant, destination factor and fallback cases. The build, 297 unit tests and seven PSP blend, dither, stencil and depth cases passed. Returning to the same Moa Therma grid at 2× removed the remaining feedback and raised the measured rate from about 6 to 8 FPS. The black patch in the top left remains. A trace still showed about 63 depth downloads per second from GE command reads.

## Execution metadata

- Date: 2026-12-19
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
