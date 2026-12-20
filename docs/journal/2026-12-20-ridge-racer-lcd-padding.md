# Read clean LCD padding without downloading the display

## Problem

The last recurring Ridge Racer readback fetched a whole RGBA5551 screen for 64 bytes at byte 960 of a 1,024-byte row. The [earlier scissor fix](./2026-12-20-ridge-racer-palette-barriers.md) handled queued draws. Already submitted pages still owned the full pitch. The final HUD strips used a scissor extending to 512, but their screen-space vertices stopped at 480. The background sprite reached 480 despite a scissor ending at 481.

## Investigation and change

[PPSSPP](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/GPU/Common/FramebufferManagerCommon.cpp#L276-L310) distinguishes drawing dimensions from pitch. [Jpcsp](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/graphics/VideoEngine.java#L5267-L5269) includes the scissor endpoint. A palette may mix CPU and GE data, so the load must still observe real changes.

Reducing snapshot width to 480 dropped the race from about 44 to 30 FPS. Subsequent 512-wide texture reads fell back to RAM and downloaded 102 snapshots in 68 frames. Keep the 512-wide snapshot. Track a separate dirty prefix when a displayed page's draws stay within the LCD. Tighten the right edge only for a simple through sprite or a pair of unexpanded through triangles at higher scales. A wider predecessor, incompatible pitch or overlapping pending surface disables the shortcut.

Limit the shortcut to reads contained in a single clean suffix. Scalar writes and mutable views must synchronize first. An early version treated a pointer used for a byte-array store as a read, which the new memory test caught.

## Verification and limits

- The WebGPU regression originally discarded the pending page on a palette read. It now verifies the full snapshot, untouched padding, the last LCD pixel and a subsequent draw into pixel 480 followed by a narrower one. Unit coverage includes crossing the row boundary, overlapping owners and writes through mutable views.
- Chrome with both workers at 2× and fast blending presented 1,018 frames in 17.016 seconds while accelerating through the timing line and into the tunnel. Restarting from the grid with traffic presented 1,022 frames in 17.116 seconds and advanced from 12th to 11th. Neither interval triggered a canvas readback in the GE worker. The HUD, tunnel lighting and mirror updated.
- Ridge Racer moves from `5. slow` to `ingame`. These samples cover part of Seaside Route 765. Other tracks, an entire race, audio and long sessions still need review.
- Build, 409 unit tests, isolated-server test, 45 standalone WebGPU tests and 31 PSP cases passed, including display, CLUT, transfer, eDRAM swizzle and VRAM.

## Screenshots

Same standing start on Seaside Route 765 at 2×, before touching the accelerator. The other cars have advanced different distances. The instrument colors and rear view should remain visible. Timing comes from the two moving runs above.

![Before, Ridge Racer speedometer and rear view at the start of Seaside Route 765](./images/2026-12-20-ridge-racer-lcd-padding/before.png)

![After, Ridge Racer speedometer and rear view at the start of Seaside Route 765](./images/2026-12-20-ridge-racer-lcd-padding/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-20
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
