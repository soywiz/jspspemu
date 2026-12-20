# Keep small post-processing strips resident across wide texture reads

## Problem

The first World Tour event in Burnout Dominator sometimes dropped to 24 FPS. Even while paused, a 75-frame sample made 113 synchronous downloads taking about 439 ms and restored a full 272-row surface from RAM 75 times. The 64-pixel RGBA5551 effect at `0x04154000` and the 512-pixel RGBA8888 target at `0x04110000` both retained the LCD scissor. The strips actually stopped at rows 64 and 128 respectively.

## Investigation and change

[PPSSPP](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/GPU/Common/FramebufferManagerCommon.cpp#L274-L310) estimates the drawing area separately from the stride. [Jpcsp](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/graphics/VideoEngine.java#L5267-L5270) includes the scissor endpoint. Keep scissoring intact and limit the rows claimed by fast, unexpanded through strips to their indexed screen bounds. All indices matter, including those following a degenerate join. Limit CPU work to 128 indices and keep the conservative path for larger batches, software rasterization, texture planes, transformed geometry and precise mode.

Trimming just the 64-pixel surface still caused 68 downloads in 45 frames. The other pass also claimed the swizzled UI texture at `0x0415c000`. Trimming both still left 46 downloads in 45 frames. A wide RGBA8888 texture starting at the second display page included the packed 16-bit effect. Its 2,048-byte rows each spanned sixteen 128-byte source rows. The GPU copy path accepted only eight. Extending it to sixteen for complete, aligned rows eliminated the remaining downloads in a 45-frame pause sample. Partial rows still use the existing fallback.

## Verification and limits

- Before the fix the WebGPU strip test marked 272 rows instead of 64. The packed texture test downloaded a snapshot. Both now pass, checking the last drawn pixel, adjacent memory, GPU copy offsets and saved bytes.
- Build, 414 unit tests, isolated-server test, 46 standalone WebGPU tests and 31 targeted PSP cases passed.
- Rebooted the European game in an isolated Chrome profile with both workers, 2× and fast blending. The first World Tour event presented 394 frames in 14.032 seconds including the transition from loading. The last eleven one-second samples all measured 30 FPS. The effects ended at 64 and 128 rows.
- A second run with the HUD presented 356 frames in 13.056 seconds. Looking into the sun still costs four readbacks per frame and drops to 23–25 FPS. This is a separate path involving a 14×14 screen copy and a palette. No claim of full speed across the course.

## Screenshots

First World Tour event, Classic Muscle, chase camera at 2×. Both runs hold Cross on the opening road. The second sample is 1.8 seconds later on the game clock. The HUD, guardrails and trees should remain visible. Timing and copy counts measure the change.

![Before, Burnout Dominator first World Tour event with the speed and score overlays](./images/2026-12-20-burnout-effect-rows/before.png)

![After, Burnout Dominator first World Tour event with the speed and score overlays](./images/2026-12-20-burnout-effect-rows/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-20
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
