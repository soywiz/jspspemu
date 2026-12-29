# Preserve native texel colors in the EyePet Adventures background

## Problem

The European EyePet Adventures language menu drew a thin magenta line through the sky and buildings at 2× and 4×. The GE trace showed a 512 by 256 indexed texture with alpha, clamped UVs, no mip levels, and a single through-mode strip covering two rows of quads. Each visible triangle mapped the background at one texel per PSP pixel. The strip also contained degenerate vertices joining the rows. Bilinear filtering at the additional host sample positions picked up adjacent palette colors.

## Change

Recognize joined through-mode palette strips where each visible triangle has an integer 1:1 mapping to its source. Use native texel centers when drawing those strips at higher render scales. Degenerate connectors can carry different UVs. Stretched strips, mipmapped textures, and wrapping coordinates retain their filtering. The background keeps the PSP texel grid at high internal resolution.

PPSSPP's software sampler applies a half-texel offset before selecting its bilinear taps. Jpcsp's software renderer clamps through-mode UVs to texture limits when clamp mode is selected. The EyePet seam occurred inside the indexed texture. [PPSSPP sampler](https://github.com/hrydgard/ppsspp/blob/facf1f401c5fe1cf56c66463352c80ec1f2f7419/GPU/Software/Sampler.cpp#L482-L508), [Jpcsp software renderer](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/graphics/RE/software/RendererTemplate.java#L1019-L1059)

![Magenta seam across the first row of the language menu](images/2026-12-30-eyepet-palette-grid/before.png)

![The same language menu with continuous sky color](images/2026-12-30-eyepet-palette-grid/after.png)

The captures are 4× WebGPU scanouts from the same saved language menu and the same 90 guest vblanks in headless WebKit. Both runs used Wasm and native-size textures, with FSR, FXAA and frame generation off.

## Verification

- The new GPU regression failed with a mixed palette color in a 1:1 grid. It now checks exact texel colors at 1×, 2× and 4×, and verifies interpolation on a stretched grid. All 141 tests in the focused Wasm integration run passed.
- At screen column 1,880 the two affected host rows returned RGB `(182, 125, 203)` and `(153, 175, 224)` in the control. Both now match the surrounding sky at `(139, 201, 235)`. The paired replay completed in 1.54 s in both builds, with 44 presented frames, zero Wasm failures and zero JavaScript dynarec compilations. The visible seam stayed absent in the same replay at 2× in WebKit and at 4× in Chromium.
- The production build passed along with 1,507 unit tests and 14 local server tests.
- In the fresh boot check, WebKit recognized its simulated camera and reached the animated language menu. Some early browser screenshots were black while the directly read GE texture already contained the menu and the WebGPU canvas was visible. Later captures showed the menu. Installed Safari display behavior remains unverified.
- In Chromium, a fresh game skipped the optional install, reached the tutorial and accepted a pet name. The explorer badge photo step asked for the PSP camera while the browser camera was connected. The trace showed no setup or frame reads at that step. The disc remains in `2. hangs-ingame`.

## Execution metadata

- Date 2026-12-30
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
