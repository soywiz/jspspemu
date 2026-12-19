# Avoid reading the next VRAM surface when shrinking a screen texture

## Problem

After [bounding RGBA effects](2026-12-20-valkyria-effect-bounds.md), capturing a 512-row texture at 0x04044000 still read rows 272–511 from RAM. Depending on the back buffer, these words belonged to two narrow effects and the depth buffer. The list actually scaled the top 272 rows to 64 rows using four adjacent sprites.

## Change and investigation

Observe the maximum V across the expanded sprite endpoints, as [PPSSPP does for texture checks](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/GPU/Common/TextureCacheCommon.cpp). Limit resident capture only for top-aligned, unrotated rectangles with positive power-of-two spans and at least one source texel per host pixel vertically. These spans give exact reciprocals and keep the last bilinear sample inside the image. A single unsupported rectangle, wrapping, magnification, mipmaps or accurate mode retains the full read. The guest texture dimensions and fallback RAM read stay unchanged.

## Verification

The new regression originally got an unspecified row limit instead of 272. It covers scale, wrap, rotation, non-power-of-two spans and a later sprite reaching row 280. The build, 321 unit tests, server check and 20 selected PSP graphics tests passed.

The first mission at Mellvere used the same isolated slot 1 and 2× render scale in all runs. For guest seconds 350–360, nine GE samples and ten CPU samples gave the following results. Times are per second of host execution and include overlapping work.

| Build | FPS | Synchronous downloads | Time in download | CPU wait for draw sync |
| --- | ---: | ---: | ---: | ---: |
| a1033fe9 | 29.89 | 670 | 418.92 ms | 447.51 ms |
| a7f9f986 | 29.90 | 405 | 124.48 ms | 115.96 ms |
| Both changes | 30.01 | 0 | 0 ms | 12.57 ms |

Presentations 3, 10, 32 and 55 matched pixel for pixel. Changing render scale restarts the canvas capture counter, so only the first 2× sequence was compared. Both images below show presentation 3 before movement.

| Before both changes | After both changes |
| --- | --- |
| ![Avan entering Mellvere with the scout ahead](images/2026-12-20-valkyria-sprite-rows/before.png) | ![The identical street, border effect and HUD without synchronous readbacks](images/2026-12-20-valkyria-sprite-rows/after.png) |

The ordinary player restored the state, approached a scout, fired, finished the attack and reached the fountain under fire at 30 FPS. The opening transition briefly showed 26 FPS while GPU tests were running. A separate 4× check rendered the scene. The zero-download result applies to the measured stationary interval at 2×. Later missions remain untested.

## Execution metadata

- Date: 2026-12-20
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
