# Preserve nearest-filtered sprite masks under xBRZ and bicubic scaling

## Reproduction and diagnosis

Harvest Moon: Boy & Girl (USA) draws the text of the abort-load prompt with 8×12 sprites. White marks appeared over strokes and letters ran together even after fixing the frame. Switching off texture scaling removed the defects. Selecting bicubic instead of xBRZ still produced them.

A GE trace showed nearest sampling and a greater-than-zero alpha test with all eight bits enabled. Reconstructed fractional alpha can turn a transparent texel into a passing fragment. This matters before blending. [PPSSPP's fragment generator](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/GPU/Common/FragmentShaderGenerator.cpp#L1031) likewise treats alpha comparisons against zero separately.

## Change and limitations

For magnified through-mode sprites that use nearest magnification, texture alpha and an active alpha comparison, look up the original texel in the already bound texture. If reconstruction changes its alpha, use that original texel before the GE color function. Opaque areas still get the selected reconstruction. Bilinear draws and non-sprite meshes retain their existing filters. This costs one additional source lookup in the affected fragment path. Alpha gradients may look sharper in affected draws.

## Verification

- A new diagonal cutout test produced white where the original alpha was zero. After the change the cutout stays empty while the next opaque texel remains white with both filters. All 37 standalone GPU cases passed.
- Build, 375 unit tests and the server test passed. Eleven PSP fixtures passed, covering exact pixel and texture behavior, magnification and minification, texture coordinates, rotation, size, texture functions, rectangles and line strips.
- Restored the same checkpoint in worker Chrome and compared xBRZ at 2× and 4×. The unwanted marks on the letters and the white fringes around the answers disappeared. The new game introduction also showed legible text and an intact bevel.

## Screenshots

Same abort-load prompt, 2× resolution, xBRZ enabled in both captures. The background keeps scrolling.

![Before, Harvest Moon abort-load text with xBRZ](./images/2026-12-20-scaled-sprite-alpha-mask/before.png)

![After, Harvest Moon abort-load text with xBRZ](./images/2026-12-20-scaled-sprite-alpha-mask/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-20
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
