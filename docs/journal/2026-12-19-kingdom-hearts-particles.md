# Avoid destination copies for Kingdom Hearts particles

## Problem

The prologue of Kingdom Hearts Birth by Sleep (Europe) reached 60 FPS in the menu but dropped to single digits as the particles appeared. The scene used over 8,000 full 960 × 544 feedback copies per second for RGBA8888 addition with double source alpha and a white fixed destination factor. Waiting for graphics consumed over 750 ms in some one-second samples.

## Change and investigation

Use the existing integer GE term in the fragment shader after fog, then add the unmodified destination with WebGPU. Doubling a normalized alpha before blending would clip factors above one. The white destination term returns the original channel for every byte. Saturating the positive source term before adding the destination does not change the saturated sum.

This follows the precomputed source approach in [PPSSPP](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/GPU/Common/GPUStateUtils.cpp#L348-L390). [Jpcsp](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/graphics/shader.frag#L856-L874) also computes a source term before the addition. Keep feedback for accurate mode, dithering, partial channel masks, non-white destination factors and subtractive operations.

## Verification

- The unit regression initially got no native blend. The build, 310 unit tests, server checks, seven PSP graphics cases and eight standalone WebGPU checks passed. The new WebGPU case draws two overlapping layers with all 256 source alpha values and checks the result against the integer expression in both modes.
- Test slot 1, no input, 2×, guest seconds 106–120. The 13-second samples went from 14.85 to 29.77 presented FPS. Matching presentations 3, 10, 32, 55, 80, 105 and 130 produced byte-identical PNGs. Subsequent animation timing diverged as the older version missed frames.
- The first playable plaza still ran at about 19 FPS, with a different mix of readbacks and feedback. The disc remains in the slow group.

## Visual comparison

These unedited captures show presentation 105 from the same save. The change improves frame delivery while keeping the blue particle trail intact.

### Before

![Blue particles following the character in the dark prologue](images/2026-12-19-kingdom-hearts-particles/before.png)

### After

![The same particles and silhouette with hardware addition](images/2026-12-19-kingdom-hearts-particles/after.png)

## Execution metadata

- Date: 2026-12-19
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
