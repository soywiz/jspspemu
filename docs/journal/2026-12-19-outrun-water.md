# Preserve OutRun's water mask at higher rendering resolutions

## Problem

The beach had black holes and white streaks across the sea. Coloring the black fragments by draw showed the clear color underneath. Suppressing alpha testing hid the problem but also flattened the waves. Changing the sampler for the final water pass made no difference. That pass already used nearest filtering.

## Investigation and change

Five through-mode sprites combine three binary images in a 64 × 64 RGB565 target. They use write masks and logical operations on the high bits of blue. The game then reads those same words as RGBA4444 and tests the alpha bits against 0x20, 0x40 and 0x80 under a 0xe0 mask. At 2×, bilinear filtering between binary source texels introduced values that failed all three comparisons.

As in [PPSSPP's rectangle check](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/GPU/Common/SoftwareTransformCommon.cpp#L1081-L1106), compare the screen and texture spans. For unblended bitwise operations and partial channel masks on integer-aligned 1:1 sprites, use the native texel center even on narrow targets with repeating UVs. Keep wrapping and the game's alpha tests. Stretched sprites still interpolate. The change does not cover mipmapped draws or byte UVs.

## Visual comparison

Both captures are the third presentation from the same isolated slot 2 in Sólo conducir, at 2×, 24.468 seconds and 16 km/h before input. In the 90 × 20 water sample starting at (200, 307), the number of pure black pixels fell from 282 to zero.

### Before · c7173481

![Black gaps between the boards and white streaks across the water](images/2026-12-19-outrun-water/before.png)

### After

![Continuous blue water with softer bands of waves behind the boards](images/2026-12-19-outrun-water/after.png)

## Verification

The new test previously read 0xb00000 where the high bits should have been 0xf00000. All seven WebGPU edge tests passed, including repeated mask coordinates and a stretched control at 1× through 4×. The build, 303 unit tests, server check and 20 PSP graphics tests passed. Accelerating and steering back onto the road with the ordinary player gave 29, 28 and 30 FPS. Moved the local game from `5. slow` to `ingame` based on this route. Other stages and modes remain unverified.

## Execution metadata

- Date: 2026-12-19
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
