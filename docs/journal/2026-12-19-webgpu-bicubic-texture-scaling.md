# Add optional bicubic texture magnification

## Prompts

> ppsspp tiene un filtro para escalar texturas, para que se vea mejor escalado

## Change

Added a Bicubic texture scaling toggle to Developer tools and both GPU worker settings paths. In Fast mode with bilinear filtering enabled and a render scale above 1×, the WebGPU fragment shader can reconstruct magnified samples with a Catmull-Rom kernel. It follows the bicubic option in [PPSSPP's graphics settings](https://www.ppsspp.org/docs/settings/graphics/#texture-scaling) in purpose. The implementation filters at draw time to use the actual bounds of each sprite or atlas tile. Upscaling a whole atlas as one image would mix unrelated cells.

## Verification

The checkerboard test previously returned solid green (65280) where the bicubic result is 4439040. Six standalone WebGPU edge tests passed including all mirrored tile edges, precise mode, half-pixel sprites, fractional offsets and a transparent red matte. The build, 294 unit tests, server checks and 26 PSP GPU tests passed. Checked Odin's dialogue at 2× and 4× and exercised the toggle on the published player bundle with NeHe 06 and Valkyrie Profile.

## Limits

The 16 samples cost GPU time, so the toggle starts off. It covers bounded sprites, recognized 1:1 paletted through strips and magnified 3D triangles. VRAM sources, resident targets, mipmapped textures, unrecognized 2D layouts and native scale keep their normal sampling. Premultiplied filtering limits transparent edge color bleed. Very sharp masks can still change coverage when the user requests smoothing.

## Execution metadata

- Date: 2026-12-19
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
