# Avoid full-screen copies in Angry Birds

## Problem

The first level of Poached Eggs ran at 27 FPS with the camera over the slingshot. The emulated clock advanced at full speed. The main thread spent roughly 730 ms per second waiting for GE list completion. The graphics trace showed over 9,500 copies per second of the entire 960 × 544 drawing area at 2×. The destination was being sampled for each triangle.

## Change

The game uses RGB565 with dithering, ADD, a white fixed source factor and one minus source alpha. This is premultiplied source-over. The existing straight-alpha optimization did not cover it because the GE selects a fixed source factor. PPSSPP maps the fixed white value to one in its host blend conversion. The fast path now selects WebGPU's `one` and `one-minus-src-alpha` for this combination. Accurate mode, disabled fast blending, non-white fixed sources and subtractive dithering still use the previous path.

## Verification

The new regression initially got no native component. The build, 304 unit tests, server checks and seven PSP blend, depth, dither and stencil cases passed. In matching nine-second intervals after loading test slot 1, the instrumented build rose from 26.99 to 55.76 FPS and the repeated framebuffer copies disappeared. The production build showed 55–57 FPS during aiming, launches and camera motion, with a sample of 51 on the result screen. Tested retry and moved the local disc from `5. slow` to `ingame`.

## Visual comparison

Both unedited captures show presentation 14 after restoring the same level 1-1 save at 2× before input. Geometry and the HUD agree. Fast mode rounds and dithers the source before host blending, which changes the pattern in the pale sky. The mean absolute channel difference across the captures was about 3 out of 255. This is a speed and precision trade-off. Other levels were not checked.

### Before

![The slingshot and three waiting birds against the dithered sky](images/2026-12-19-angry-birds-blending/before.png)

### After

![The same scene with native blending and a subtler pattern in the sky](images/2026-12-19-angry-birds-blending/after.png)

## Execution metadata

- Date: 2026-12-19
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
