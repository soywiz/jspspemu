# Keep restored stencil backed through read-only draws

## Problem

Syphon Filter Logan’s Shadow (Europe, UCES00710) ran at roughly 48 FPS during movement in the first training room at 4×. The same route at 2× reached 58.5 FPS and 97.8% of guest speed. The 4× trace showed no mapped framebuffer reads. In a 73-frame sample, 949 standalone command buffers backed up the WebGPU depth attachment’s stencil aspect, although the alternating 128-pixel-wide RGBA5551 effect targets had no stencil-writing draw calls. Each backup covered the full 2048 × 1088 host aspect. Suppressing guest debug output and disabling xBRZ both left performance near 48 FPS.

## Change

The framebuffer records when a GPU restore copies the color surface’s backing stencil into the active depth attachment. Color-only draws and draws with no effective stencil write keep the backing valid. The draw path invalidates it for stencil operations that can write with the current mask. Rebinding either attachment, invalidating color, and CPU stencil uploads also clear the record. The existing deferred backup handles those cases, and framebuffer callers that encode raw render passes keep conservative staging.

## Verification

- The new WebGPU regression failed when staging a color-only pass marked the restored stencil as pending. With the fix, the GPU test skips that copy and verifies that a later stencil write survives a target switch. The framebuffer restore and raster edge suites passed 90 of 90 checks.
- Build and unit checks passed, including 663 unit and 12 web serving tests. The PSP stencil write-mask and render-target copy, depalettization and screenshot cases passed 4 of 4.
- In isolated Chrome, four six-second replays used the same training save, analog input sequence, 1920 × 1088 framebuffer and xBRZ. The previous staging logic presented 45.3 and 48.2 FPS. The new path presented 48.8 and 49.0 FPS at 81.7% and 82.0% guest speed. Backups fell from about 15 per presentation to 1.4. The visible capture 30 guest vblanks after loading matched byte for byte.
- The game remains in `5. slow`. This check covered training movement. Combat, later effects and sustained original speed at 4× remain unverified.

## Execution metadata

- Date — 2026-12-27
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
