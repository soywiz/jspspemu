# GPU texture scaling for higher render resolutions

## Problem

The fast renderer could soften enlarged texels but left staircase edges on diagonal lines. Scaling dynamic render targets or filtering across unrelated atlas tiles can introduce new seams.

## Change

The WebGPU compute pass reconstructs four corners per source texel using color distance, gradient direction and coverage. The 2× path averages the 4× coverage. At 3× and 4× the renderer samples the 4× result. A 64 MiB cache holds reconstructed textures on the GPU and follows changes to source data and palettes. The draw samples the original for minification and constrains filtering at atlas boundaries.

The player defaults to xBRZ for eligible fast draws above 1×. Developer tools can select Off or Bicubic instead. Both worker and main-thread renderers use the same setting. Precise mode, disabled bilinear filtering, mip chains and VRAM targets keep their existing sampling.

## Investigation notes

Compared PPSSPP at `cde820ca0632f70551369189e8f29146da5858c1` (`assets/shaders/tex_2xbrz.csh` and `tex_4xbrz.csh`) and Jpcsp at `00ac4d6daedd89c0492093ae83fb0d3d819af414` (`RenderingEngineLwjgl.setTexImagexBRZ`). The implementation uses WGSL and runs with the drawing commands. An initial scale check also enabled the filter at 1× with supersampling. A regression test caught the changed diagonal pixel, so the filter now follows the visible resolution.

## Verification

A rotating NeHe cube moved between browser captures. For comparison, replayed the same Puzzle Bobble Pocket round selection GE submission 320 at 960×544 on WebGPU, changing only the filter. Inspect the curved lettering and outlines.

![Round selection at 2× with the original texture samples](images/2026-12-20-webgpu-xbrz/before.png)

![Same round selection with xBRZ smoothing the diagonals at 2×](images/2026-12-20-webgpu-xbrz/after.png)

The initial diagonal test read white instead of half coverage before the compute pass. Tested diagonal coverage, adjacent tiles, palette replacement, native and precise sampling, the build and unit suite. Exercised NeHe 06 in Chrome with and without workers and Puzzle Bobble Pocket with split workers. Texture churn and unusual atlases still merit per-game checks. These screenshots do not establish a performance gain.

## Prompts

- También estaría bien que escalásemos las texturas con el mismo filtro que ppsspp para que se vean mejor en escalas superiores a 1x
- Hay un escalado más avanzado que entiendo que se podrá implementar en webgpu
- También sube scteenshoots del antes y el después co. El xBRZ

## Execution metadata

- Date 2026-12-20
- Provider OpenAI
- Model Unavailable (not exposed by runtime)
