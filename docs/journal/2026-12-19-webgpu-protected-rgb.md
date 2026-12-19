# Avoid color feedback on channel-masked draws

## Problem

WipEout Pulse issued over 3,500 full-screen copies per second on the Moa Therma White starting grid for unblended triangles whose PMSKC protected all RGB channels. Skipping those triangles would discard the depth and stencil work.

## Change

Apply WebGPU channel write masks to unblended draws as well as native blends. Fully protected RGB needs no destination fetch. Logic operations that can write color and partially masked bytes still use the shader. This follows the channel distinction in PPSSPP GPUStateUtils.cpp and Jpcsp VideoEngine.java.

## Verification and risks

The regression counted two unnecessary copies on depth-tested points before the fix. It now checks zero copies, red/green and depth-only write masks, and unchanged depth comparison and writes. The build, 296 unit tests and seven PSP blend, dither, depth and stencil cases passed. At 2× the grid advanced from about 4 to 6 FPS. Traces no longer included feedback for the fully masked draws. The remaining copies involve a dithered RGB565 target. A black square was present before and after the change.

## Execution metadata

- Date: 2026-12-19
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
