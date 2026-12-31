# Store one texture plane per through sprite

## Problem

The 4× Vineta K start in WipEout Pure still spends much of each guest frame waiting for color VRAM. A matched 180-VBlank trace located 1.51 seconds inside `drawImage`, most of the 1.66 seconds captured in the GE canvas readback path. The hot guest read was the low halfword of a texel on a 256-wide RGBA8888 effect target.

The trace linked this read to a 660-sprite batch. The batch groups 16×34 rectangles into passes with 11 vertical offsets and a repeated set of modulation weights. The source is another GPU-resident framebuffer. Both RGB blend factors are one, and alpha, color and depth tests are disabled. The texture is linearly sampled with clamp on both axes. The traced draw offers a specific workload for testing how to combine additive samples while preserving the original per-tap integer texture modulation and coverage.

## Change

Store the seven texture-plane words once per expanded sprite. The vertex shader selects the plane with the sprite index, and the xBRZ region detector walks the same compact layout. The 660-sprite draw now uploads 18,480 bytes of texture planes where it previously uploaded 73,920. Plane generation, per-corner positions and colors, filtering and fixed pipeline state keep their existing semantics.

## Investigation notes

- The prepared-canvas prototype encoded one predicted halfword in the same submission as the source draw. A verification run compared 404 values with the normal download, including 41 nonzero values, without a disagreement. Two warm xBRZ trials at 4× measured 37.71–38.01 FPS. Two neighboring controls measured 38.53–38.68 FPS. The extra capture did not improve throughput and stayed outside the renderer.
- An experiment removing a derivative correction from the zero-bias sprite shader measured 37.33–38.57 warm FPS against 38.39–38.40 in the controls. One first trial had an 809 ms guest VBlank interval. That shader experiment was dropped.
- The compact-plane change measured 38.50–38.53 warm FPS against 38.76–38.83 in two alternating controls at 4× with xBRZ. Each 300-VBlank replay presented 296 frames with no Wasm failures or JavaScript dynarec compilations. The probe verifies the upload reduction. It does not show a throughput improvement in this scene.

## Verification

- The new layout test failed with 84 words for three sprites before the change and passed with 21 afterward. It covers upright, rotated and degenerate sprites. The TypeScript build passed along with 1,783 unit tests and 14 server checks. The loopback server check required a rerun with local network access.
- Headless Playwright passed six WebKit and seven Chrome cases covering sprite wraps, xBRZ reconstruction, masked copies, and exact 4× shader output. The static shader comparison is specific to the Chrome graphics path.
- Five PSP fixtures for rectangles, filtering and render-target copies passed with both Wasm and the interpreter. The preceding full Wasm run on the earlier compiler change completed with 835 of 835 integration cases passed.
- WipEout Pure remains in `5. slow`. The timing run used headless WebKit. Native Safari and longer races remain unverified.

## Execution metadata

- Date 2026-12-31
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
