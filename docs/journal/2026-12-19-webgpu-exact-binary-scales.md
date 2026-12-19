# Use exact binary scaling in WebGPU GE calculations

## Problem

The PSP coverage fixture draws a 480×33 strip of two triangles. The fixed-point V plane reached texel 10 at the center of the right triangle. A model sampling row 9 across all 480 columns gave the emulator's checksum (5b33c861). Using row 10 for the right 240 columns gave the hardware checksum (70a2c530). Both plane coefficients and triangle ordering were already correct.

## Investigation and change

- A temporary unit-W shortcut made the strip pass. On this WebGPU adapter the approximate `exp2` in the reciprocal could turn an exact 1 into a slightly smaller number. Integer UVs then selected the preceding texel. A new independent nearest-sampling test read red (255) instead of green (65280) with the old shader.
- Use WGSL `ldexp` to adjust the binary exponent in table results, matrix and viewport calculations and lighting. Correcting only the reciprocal left 19 pixels wrong in the rotated triangle. Changing the matrix weights fixed those pixels. Changing the final light power scale fixed the remaining spotlight discrepancy.
- Restored the shared projected-point transform from before [the point workaround](2026-12-19-transformed-point-rounding.md). The four differences disappeared with exact scaling even with that transform enabled. This supersedes the earlier explanation based on double rounding.

## Verification and risks

The build, 293 unit tests, server test, all three standalone WebGPU edge tests and all 114 distinct GPU fixtures passed on the local adapter, including the slow DXT5 test. The earlier baseline log had 18 failures. The final 23 fixtures also passed in a separate run. Other GPU drivers may implement the built-ins differently. Native PSP checks do not establish that every enhanced-resolution effect is artifact-free.

LocoRoco ran at 59.96 FPS over 26 seconds on the first stage with the new shader. LocoRoco 2 ran at 59.91 FPS over 22 seconds with the preceding edge changes. Both responded to tilt and progressed through the tutorial. Moved both to ingame. Bomberman ran at 29.88 FPS over 26 seconds during stage 1-1. Movement and bomb damage worked, but a possible seam in the animated world map needs comparison, so its visual-issues classification remains.

A separate short CPU-only startup pass covered 44 images. One ISO without a PSP boot file contained a PS2 `SYSTEM.CNF` with `BOOT2` and an SLUS executable. Left it in place. Passing the short startup probe alone does not establish playability.

## Execution metadata

- Date: 2026-12-19
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
