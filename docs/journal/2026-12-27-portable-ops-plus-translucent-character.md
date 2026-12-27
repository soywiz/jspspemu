# Keep Portable Ops Plus at full speed when the character fades

## Problem

The USA release of Metal Gear Solid Portable Ops Plus (ULUS10290) fell to roughly 2 FPS at 4× when the camera moved close enough to make Dingo translucent in the tutorial. The opaque character ran at 20 FPS with the guest clock at 60 Hz. The faded mesh used dithered RGBA5551 additive blending with two fixed RGB factors, `0x404040` and `0xc0c0c0`. The two factors could not share WebGPU's blend constant, so the existing fallback copied the 1920×1088 destination once per rendered triangle.

## Change

Use the existing fixed-source shader for this additive operation in fast RGBA5551 mode. The shader multiplies the source by SFIX with GE integer rounding and WebGPU applies DFIX to the live destination. As with other 5551 fast blends, dithering is applied to the source before the hardware blend, which can change the low color bits. The exact path applies dither after combining both terms. [PPSSPP software pixel order](https://github.com/hrydgard/ppsspp/blob/master/GPU/Software/DrawPixel.cpp#L3299-L3322) · [Jpcsp software pixel order](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/graphics/RE/software/RendererTemplate.java#L1384-L1426)

## Verification

The new test failed on the previous path and passed after the change. It also checks that precise blending, disabled fast 16-bit blending and a partial RGB mask retain the fallback. The build, 692 unit tests, 12 local server tests and the PSP blend and dither fixtures passed.

In Chrome with the JavaScript dynarec, WebGPU at 4× and xBRZ textures, restored the same state at the tutorial wall where the camera clips into Dingo. Five frames took 3.557 seconds before the change, with 31,825 full-frame copies. After the change, 66 frames presented in 3.306 seconds with zero copies and 199 guest vblanks. With fast-forward, the same state went from five frames in 3.497 seconds to 289 in 3.314 seconds. The stationary captures from the two builds had a normalized RGB RMSE of 0.0083. They include small differences in idle animation phase.

Restored a second state at the start of the corridor and repeated movement and camera rotation for 6.406 seconds. It presented 127 frames, advanced 382 guest vblanks and needed no framebuffer copies. Verified the first tutorial area and successful save state restore. Later missions and multiplayer remain unverified.

## Execution metadata

- Date — 2026-12-27
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
