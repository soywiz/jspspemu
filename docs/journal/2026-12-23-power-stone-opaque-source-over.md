# Power Stone opaque RGBA4444 draws

## Change

The first arena in Power Stone Collection configures source-over blending for most lit models. A GE trace showed that those models have no per-vertex color, both material and global ambient alpha set to 255, and texturing disabled or configured to leave the fragment alpha alone. The framebuffer was copied before each triangle even though the source was opaque.

For RGBA4444 in Fast, the draw driver skips the destination copy when these states prove that source-over is a direct replacement. It still uses the normal shader for depth, stencil, color and alpha tests, dithering and the four-bit framebuffer conversion. Translucent textures, partially transparent lighting, per-vertex alpha and Accurate retain the existing blend path.

## Verification

- The WebGPU regression first failed on an unexpected copy. It now matches the precise output of lit source-over draws and verifies that using texture alpha or lowering ambient alpha keeps the copy.
- Production build, all 660 unit cases, 12 player and serving checks, 55 WebGPU edge checks and 44 PSP GPU integration cases passed.
- A 4× replay of the first arena introduction went from about 3.2 presented FPS to 13.2–13.3. During the first playable fight against Jack, input and motion worked at about 10 FPS in a 7.5-second sample. The game remains in `3. slow-and-visual-artifacts`.
- After skipping the opaque draws, the residual profile still recorded roughly 880 full-scissor copies per frame. Palette tracing confirmed that many remaining T8 materials have intermediate alphas and use linear filtering. Their copies remain necessary with the current draw path. The projected text issue remains separate.

## Execution metadata

- Date — 2026-12-23
- Provider — OpenAI
- Model — gpt-6.2-sol
