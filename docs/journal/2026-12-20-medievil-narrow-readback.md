# Read the active columns of narrow WebGPU effects

## Problem

After [tracing the depth wait](2026-12-20-medievil-depth-wait.md), I checked the actual data being read in Dan’s Crypt. A 64×64 color, stencil and depth pass produced 512×128 canvas pixels and allocated two complete 512×272 CPU planes. The consumer needed 64 columns of each row. This also happens when the camera moves.

## Investigation

The small depth plane repeated byte for byte for 63 reads with the character idle. A temporary browser probe alternated normal reads and reuse of the last result to estimate the cost of the wait. In motion, 18 out of 53 fresh reads in one two-second interval changed, with 665 changed words in total. Addresses, stride, and dimensions cannot prove the previous depth is still valid. Removed the probe. No cached depth values are substituted.

[PPSSPP](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/GPU/Common/FramebufferManagerCommon.cpp#L1245-L1288) bounds framebuffer downloads by the surface being read. Its special color download at the same address belongs to Danganronpa. [Jpcsp](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/graphics/VideoEngineUtilities.java#L300-L406) handles GE copies and stencil separately.

## Change

The lazy path takes the larger active width of the color and depth writes. Restrict compute dispatch, the canvas viewport and the CPU read rectangle to that extent. Decode into two equal planes ending at the last required row with the original 512-word pitch. Both mirrored reads and saved resident textures use the halfway point of the returned data for depth. The backing GPU layout, mapped screenshot path, CPU synchronization, and shader depth calculation are unchanged.

## Verification and limits

- Before the change the depth-only test dispatched 64 workgroups instead of 16. The narrow mock read missed the last mirrored depth word. Both tests now pass along with the build, 384 unit tests, server check, 37 standalone WebGPU tests, and 16 PSP graphics cases including depth precision, transfers, stencil and render targets.
- Tested the two worker bundles in a separate Chrome session with deterministic input words. All requested pixels matched for combined 64×64, depth-only 128×128, full 512×272, offset RGB-only, and 68-column unequal-height cases. The bundled sprite demo rendered in the same profile.
- At 64×64, the canvas read shrank from 256 KiB to 32 KiB and the allocated CPU planes from 1,114,112 to 262,144 bytes. Median isolated times in two opposite-order comparisons were 1.345 to 1.120 ms and 1.285 to 1.105 ms over 105 warm reads per build. Tail times varied. These measurements exclude outstanding game draws. This reduces copying but cannot remove the synchronization wait. No in-game FPS improvement or change of compatibility tier is claimed.

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-20
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
