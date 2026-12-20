# Preserve one-pixel borders through scaled intermediate targets

## Reproduction

In Harvest Moon: Boy & Girl (USA), select Boy, open Continue with no matching save, then back out. The abort-load prompt has a light and dark bevel at 1×. At 2× only a few corner points remained. A fresh launch and the restored state both showed it. Turning off xBRZ improved the letters but left the frame missing. Precise blending made no difference to the frame.

## Investigation and fix

The GE submitted eight individual through-mode lines and six corner points to the target at 0x040cc000. Their vertices used signed 16-bit screen positions with unsigned depth and material color. WebGPU rendered each line one host pixel wide. A subsequent pass sampled the 320×240 area starting at (80,16) into a 480×272 quad. Those thin lines fell between its samples.

[PPSSPP expands line geometry](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/GPU/Common/SoftwareTransformCommon.cpp#L1305-L1348). Here the existing GE diamond coverage rasterizer already produces PSP pixels for float lines. It now handles scaled untextured through lines with short positions and either RGBA8888 or material colors. Each covered point fills the scaled PSP pixel. The material path leaves out color storage so it cannot overwrite the position. Native short draws keep the previous path.

## Tests and risks

- A first test resized the target after a 1× draw, so its VRAM contents hid the missing line samples. With a fresh target and clean VRAM at every scale it failed before the change, returning black instead of 0x0080ff. It now checks horizontal and vertical coverage and adjacent pixels from 1× through 4×.
- All 36 standalone WebGPU tests, 375 unit tests, the build and server test passed. PSP primitives cases for lines, points, Bézier and spline also passed.
- Chrome restored slot 1 after the title launcher and showed the complete bevel at 2× and 30 FPS. Remaining risks include the cost of very long line batches and other line formats. This change leaves antialiased material-only lines, textures and stencil on the existing path. The xBRZ font issue is separate.

## Screenshots

Both captures use 2× resolution with texture scaling off. Look at the light left edge and dark bottom and right edges. The background scrolls.

![Before, Harvest Moon abort-load dialog at double resolution](./images/2026-12-20-scaled-short-lines/before.png)

![After, Harvest Moon abort-load dialog at double resolution](./images/2026-12-20-scaled-short-lines/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-20
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
