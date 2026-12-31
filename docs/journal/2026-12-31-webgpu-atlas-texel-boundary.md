# Preserve clamped atlas texel centers in WebGPU filtering

The direct-color panel regression reported a red value of 15 at a boundary on the GitHub Actions Vulkan adapter. The existing 16-wide case passed in headless WebKit, Chromium Metal and Chromium SwiftShader on macOS. A second fixture uses a 28-texel row and a green tile beginning at U=15. SwiftShader reproduced the same 15-unit red contribution in the first pixel at 4×. The clamped center is 15.5 texels. Normalizing it and scaling back can produce 15.499999 before the GE truncates to sixteenths of a texel.

The level-zero sampler now consumes the clamped coordinate in texels. Mip selection still uses normalized coordinates for other levels. The GE's original filter precision stays in place. PPSSPP's software sampler truncates to four fractional bits and subtracts half a texel before selecting its adjacent taps. Jpcsp applies through-mode wrap bounds in texel units. The atlas panel limit is an emulator rule for extra samples at higher resolutions. [PPSSPP sampler](https://github.com/hrydgard/ppsspp/blob/facf1f401c5fe1cf56c66463352c80ec1f2f7419/GPU/Software/Sampler.cpp#L482-L508) · [Jpcsp software renderer](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/graphics/RE/software/RendererTemplate.java#L1019-L1059)

## Verification

The 28-wide regression requires green RGB across the full 4× panel. SwiftShader previously returned `0x00ef0f` at its first sample. The 16-wide and 28-wide tests passed after the change on headless WebKit, Chromium Metal and Chromium SwiftShader. The web build passed, along with 1,785 unit tests, 14 local server tests and all 150 cases in the focused Wasm integration run. The published revision `c4269d94` passed the 28-wide case on Linux Vulkan as well. The original 16-wide case still returned red 15 on that adapter. The [diagnostic run](https://github.com/soywiz/jspspemu/actions/runs/52947456746/job/163928475131) repeats the original test with the failing coordinates and scale in its assertion.

## Execution metadata

- Date 2026-12-31
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
