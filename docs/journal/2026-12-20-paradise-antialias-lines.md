# Remove the colored mesh overlay in Dead or Alive Paradise

## Problem and evidence

The [depth texture optimization](2026-12-20-paradise-depth-textures.md) kept the original output, including flickering red, green and black lines. I checked for cracks between triangles. In one frame, the GE explicitly redrew the mesh using line strips with 16,345 indices, antialiasing enabled, alpha blending and the `REPLACE` texture function. These lines sampled the 512 × 512 texture at `0x04044000`. Changing triangle coverage would not remove that pass.

## Change and limits

PPSSPP's `GPU/GPUCommonHW.cpp` (cde820ca) names this game in its AA line exclusion. Jpcsp's `VideoEngine.java` (00ac4d6d) also drops AA lines with `REPLACE`. WebGPU currently draws these as solid one-pixel lines. In fast mode we skip the subset that blends a VRAM texture, after consuming the PRIM stream but before taking a texture snapshot. The saved strip endpoint survives for `KEEP_PREVIOUS`.

This is a rendering heuristic. Games could intentionally draw lines with that combination. Enabling precise blending retains the original draws, as do untextured, nonblended and non-VRAM lines.

## Comparison

Both captures show the same dialogue strip at presentation 10 after loading isolated slot 3, 2× scale and no input. Look at the center behind the text.

**Before** (`fa54ae35`), solid green and red lines trace the mesh.

![Colored line strips cross the middle of the dialogue box](images/2026-12-20-paradise-antialias-lines/before.png)

**After**, the underlying shaded geometry remains visible without the grid.

![The center of the same view has continuous shading](images/2026-12-20-paradise-antialias-lines/after.png)

## Verification

The new regression originally emitted both unwanted batches. It checks indexed lines, a strip continued after AA is disabled, preceding triangles, texture captures, ordinary modulation, RAM textures and disabled blending. The build, 331 unit tests and four PSP cases passed (`gpu/exact/lines`, `gpu/primitives/immediate`, `gpu/primitives/lines`, `gpu/primitives/linestrip`). The normal browser build reproduced the clean result in slots 2 and 3. At the second point the scene still ran below 30 FPS and the dialogue stopped advancing. Gameplay remains unverified.

## Execution metadata

- Date: 2026-12-20
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
