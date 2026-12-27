# Reuse the destination snapshot for RGB565 color masks

## Problem

Split/Second presented about 3 FPS during the Airport Terminal introduction at 4×. The guest clock advanced it at the intended rate. A ten-second capture measured more than 116,000 color copies and about 8.4 seconds waiting on GPU submissions. The dominant operation was a through-mode strip of 644 indices writing an RGB565 target with mask `0x0fffff` and blending disabled.

## Change

Through triangles in the fast RGB565 path can share a destination snapshot when they read only the packed bits that the color mask preserves. This applies to overlapping triangles as well. A blend or a non-copy logic operation can read writable destination bits, so those draws still use the ordinary feedback path. The share uses the existing RGB565 shader and does not change how bits are packed or interpreted. [PPSSPP BlueToAlpha compatibility notes](https://github.com/hrydgard/ppsspp/blob/ee224a78aaec4f103eb1fc0cc41f6273b3336f10/assets/compat.ini#L1230-L1255) · [Jpcsp software color mask](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/graphics/RE/software/RendererTemplate.java#L1544-L1545)

## Verification

- The folded-strip WebGPU repro needed two copies before the change. It now matches five separately drawn triangles pixel for pixel at 1× and 4× with one copy. An initial comparison between precise and fast rasterization also changed the vertex bias, so the final test compares both draws in fast mode.
- From the same Airport Terminal checkpoint, Chromium presented 24 frames with 93,344 copies before the change and 233 frames with 9,847 copies afterward. Both samples ran for eight wall-clock seconds at 4×. Driving at the same render scale reached roughly 20 FPS. The remaining large copies come from separate blended overlays in the race.
- The build, 688 unit tests, 12 server tests, 64 WebGPU edge tests and the `gpu/commands/blend565` and `gpu/stencil/writemask` fixtures passed.

## Execution metadata

- Date: 2026-12-27
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
