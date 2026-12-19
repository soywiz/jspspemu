# Keep adjacent VRAM targets out of screen tile reads

## Problem

Sonic Rivals 2 (Europe), Blue Coast Act 1, ran at 1.94 FPS from the starting lights. The same slowdown occurs from a fresh boot. The GE reads a 512 × 512 texture at 0x040cc000 as a 32-bit index and as RGBA. The next target starts at 0x04154000, exactly 272 rows later. Fetching the unused rows forced a submission, a synchronous download and a new texture decode for nearly every tile.

## Change

In fast mode at 2×, bound the hazard check and the texture snapshot with the same footprint for two mappings. One is a nearest-filtered strip at unit clip W with V aligned to screen rows. The other is an aligned 2:1 sprite reduction whose vertical filter taps end at the last texel center. Check the actual GE vertex bytes once and draw those bytes as a separate primitive. Keep the original texture dimensions for sampling. All other mappings retain their existing path.

## Investigation notes

PPSSPP at cde820ca uses maximum observed V in `GPU/Common/TextureCacheCommon.cpp` when hashing tall textures. Jpcsp at 00ac4d6d keeps the memory stride and texture height separate in `BaseRenderer.java`. Here the alias matters before hashing, when the list runner decides to wait. Limiting only the indexed reads gave about 3 FPS. A flat cap on all 512-row reads also discarded valid texels and was excluded from the implementation.

## Verification

The new regression failed before the change. It exercises deferred writes and queued render targets on either side of the boundary, shifted V, filtering, 3× and accurate mode. The build, 318 unit tests and 20 WebGPU PSP cases passed, including filtering, rectangles, palette rendering, texture functions and render target copies.

An instrumented 17-second browser run at 2× from the same isolated slot 2 reached 10.64 FPS. The third presentation from the restored state matched exactly. At later presentation counts the timer, lights and characters were at different animation phases. The screenshots below show the identical early frame. Remaining costs include palette comparisons and repeated framebuffer copies.

| Before, 1.94 FPS | After, 10.64 FPS |
| --- | --- |
| ![Sonic and Shadow at the first countdown light before bounding tile reads](images/2026-12-20-sonic-screen-tiles/before.png) | ![The same starting line with identical pixels after bounding tile reads](images/2026-12-20-sonic-screen-tiles/after.png) |

## Execution metadata

- Date: 2026-12-20
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
