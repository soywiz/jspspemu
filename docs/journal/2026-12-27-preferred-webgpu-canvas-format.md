# Use the preferred WebGPU canvas format

## Problem

Chrome reported that the game configured RGBA8 canvases on hardware that prefers BGRA8. The game canvas and the canvas used for synchronous framebuffer downloads each configured a fixed format. The artwork preview used the same fixed format for its compute output.

## Change

Ask WebGPU for the preferred format when configuring each canvas. Keep GE render targets and neural compute outputs in RGBA8 and use the presentation render pass when the destination has a different channel layout. The direct copy remains available when the formats match. FXAA and FSR target the appropriate output format. Framebuffer download still checks every color channel, stencil and depth with its startup fixture. [WebGPU canvas configuration](https://developer.mozilla.org/en-US/docs/Web/API/GPUCanvasContext/configure)

## Verification

- The build and all four Deno presentation cases passed, including red and blue on BGRA output with no filter, FXAA, FSR and Anime4K. The first run of the GPU edge suite failed because a seeded framebuffer in the test replaced the production presentation filter. Preserving that filter in the fixture restored all 62 cases.
- One browser warning came from an old test bundle containing the prior artwork scaler. Rebuilding the browser tests confirmed both artwork filters still preserve color and transparency.
- The development port 8001 was closed when queried. Started the isolated development server there and tested the European The 3rd Birthday disc in a separate Chrome session. The renderer selected BGRA8 for its canvas and passed the lazy readback byte check. The four F10 profiles updated the renderer while the game continued presenting roughly 30 FPS around its autosave notice. This capture of console events and the artwork test contained zero canvas format warnings.

## Execution metadata

- Date 2026-12-27
- Provider OpenAI
- Model Unavailable (not exposed by runtime)
