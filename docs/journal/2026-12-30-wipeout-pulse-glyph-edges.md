# Prevent atlas bleed in projected WipEout Pulse glyphs

## Problem

At 4× internal resolution the Spanish main menu showed narrow strokes between characters and small marks between menu rows. Chrome reproduced them with texture xBRZ enabled, with texture scaling off, and with the xBRZ triangle-fan path disabled. At 1× the marks disappeared. The lettering draws were bilinear, alpha-blended projected sprites sourced from three palette atlases. Their xBRZ reconstruction factor was zero.

## Change

For projected sprites that use direct coordinates, alpha blending, a palette texture with alpha and linear filtering without mipmaps, bound the affine UV samples at higher resolutions to the first and last 1× sample centers on each axis. Interior samples keep bilinear filtering. Mirroring and axis swapping follow the existing sprite slope, and UVs outside the texture retain their addressing behavior. The native and precise paths keep their existing sampling.

PPSSPP's native software path evaluates a UV plane at the rectangle's covered pixels. Jpcsp's software path computes texture steps from the projected corner distances. The new bound applies to the extra WebGPU samples at higher resolutions. [PPSSPP rectangle rasterizer](https://github.com/hrydgard/ppsspp/blob/29f0a23/GPU/Software/Rasterizer.cpp#L1984), [Jpcsp 3D sprite stepping](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/graphics/RE/software/BasePrimitiveRenderer.java#L285)

## Verification

- At 4× the retail main menu rendered without the stray strokes in Chrome with xBRZ off and on. Toggling only the new sampling bound in the same game session reproduced the before and after results.
- The new WebGPU regression rendered two palette sprites sharing an atlas, including one mirrored tile. Before the fix it passed at 1× and read the neighbouring red texels at the first corner at 2×. It now passes at 1×, 2× and 4×, including a third sprite with repeating UVs. All 86 WebGPU edge tests passed.
- The web build, 1,643 unit tests, 14 server tests and four PSP autotests passed. The PSP cases covered rectangles, texture sampling, rotation and mipmaps. The server test needed a local listener outside the sandbox.
- The bundled PSP sprite demo rendered through WebGPU at 4× in Chrome and WebKit. It used the installed WebKit executable because the revision requested by Playwright was absent.
- Rechecked published `main` at `5a0ebeeb` in Chrome WebGPU with the same retail disc and the Spanish menu at 4×. Disabling only the sample bound reproduced the strokes with texture scaling off. Enabling the bound removed them with xBRZ on and off, and the draw trace recorded a reconstruction factor of zero for the projected glyph atlases in all three captures. The web build and all 86 WebGPU edge tests passed on this revision. Running the Deno tests outside the sandbox provided access to the local GPU adapter.
- Repeated the three captures on published `main` at `8d795463` after the subsequent framebuffer and CPU changes. The same thin strokes returned only when the sample bound was disabled. The trace showed the bound active on all 588 sampled glyph draws with xBRZ enabled, with a reconstruction factor of zero. The web build and all 86 WebGPU edge tests passed again. The bundle served at `localhost:8000` also contained the corrected shader and draw condition.
- Reproduced the comparison at published `b5090a0e` with the same disc, Chrome WebGPU and 4× internal resolution. The 534 glyph draws with the bound disabled and both sets of 588 draws with the bound enabled all had a reconstruction factor of zero. The strokes appeared in the capture with the bound disabled.

## Screenshots

Chrome WebGPU at 4× internal resolution with texture scaling and presentation upscaling off. Both crops show the Spanish main menu with the first option selected. Its background and selection glow animate between captures.

![WipEout Pulse with narrow stray strokes beside glyphs and specks below the second menu option](./images/2026-12-30-wipeout-pulse-glyph-edges/before.png)

![The same WipEout Pulse menu after bounding texture samples to each glyph's native sampling range](./images/2026-12-30-wipeout-pulse-glyph-edges/after.png)

## Execution metadata

- Date 2026-12-30
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
