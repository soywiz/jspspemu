# Use the specialized mesh shader for dithered triangles

## Problem

WebGPU timestamps in the first ship fight of Syphon Filter Logan’s Shadow put 871 ms of a 1.27-second 4× sample inside the main GE draw passes. Packing framebuffer snapshots took 26 ms and the restore compute passes took 13 ms. Grouping by framebuffer showed about 1.05 seconds across the two 512-wide RGBA5551 scene targets in a separate 51-frame sample. The 128-wide effects accounted for about 100 ms. The longest scene passes took 22–23 ms. Two material families accounted for almost all submitted indices. Both used textured triangles, lighting, fog and dithering. Dithering alone excluded them from the mesh shader.

## Change

Allow dithering in the specialized mesh pipeline. Both shader entry points use the same dithering matrix, RGB clamp and native framebuffer quantization as the general pipeline. Sprites and effects that need other inputs continue to select their existing shader variants.

## Verification

- The existing shader-selection test failed after adding an expectation that lighting, fog and dithering share the textured mesh pipeline. With the fix, the test also verifies that the specialization keeps the dithering bit and rejects effects that it cannot render.
- Build, 663 unit checks and 12 serving checks passed. The PSP dither, render-target screenshot and stencil write-mask cases passed 3 of 3.
- Four six-second replays of the turret fight used slot 5, the same analog and fire input, 1920 × 1088 resolution and xBRZ. The general path measured 27.0 FPS on the first run and 29.3 FPS warmed up. The specialized path measured 30.8 and 30.9 FPS, both at about 51.3% guest speed. The capture 30 guest vblanks after restore matched byte for byte. A later capture differed in 0.85% of pixels, including the animated turret heat indicator.
- The game remains in `5. slow`. The gain applies to the measured fight. Sustained original speed at 4× still requires reducing the remaining scene draw cost.

## Execution metadata

- Date — 2026-12-27
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
