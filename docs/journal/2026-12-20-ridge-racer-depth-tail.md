# Keep intact depth rows behind a color effect

## Problem

The European Ridge Racer ran at 27–30 FPS on the starting straight. In a 19-frame sample Chrome downloaded one color buffer and one depth buffer each frame. The first texture read at `0x04088000` requested 256 rows of RGBA8888. A 137-row effect covered the start of the translated depth buffer, leaving 121,856 bytes of the requested texture in that buffer.

## Investigation and change

A trace after the download showed no depth owner. Checking immediately before the first read of the gap revealed a pending depth write with one overwritten interval. The renderer rejected the whole snapshot. Clipping to the effect height would risk losing pixels used by filtering or later draws.

For a mixed texture, use the memory manager's live intervals to decode complete rows directly from the saved depth plane. Keep the original bank offset and route split rows through the existing RAM merge. [PPSSPP](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/GPU/Common/FramebufferManagerCommon.cpp#L796-L814) also considers the newest color and depth owners when resolving overlapping targets. [Jpcsp](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/graphics/VideoEngine.java#L6623-L6630) recognizes texture reads from the depth mirror. The interval selection here is specific to jspspemu's memory manager.

## Verification and limits

- The regression initially counted one download instead of zero. It now checks the original queued texture, replaces a single word in row 174 and compares the new texture byte for byte with guest memory.
- Build, 408 unit tests, isolated-server check, 43 standalone WebGPU cases and 27 PSP graphics tests passed.
- Chrome with both workers at 2× recorded 75 downloads across 75 presented frames in 1.90 seconds. A separate trace found only palette reads. The HUD showed 39 FPS under acceleration and 40 while braking. The remaining palette traffic and 64 feedback copies per frame still need investigation.

## Screenshots

Seaside Route 765 with the Skykid Fiera Type-S at rest after the countdown. Both captures use the same camera and settings. The other cars have advanced different distances. The optimization should preserve the road, mirrors and HUD.

![Before, Ridge Racer on the starting straight with the speedometer at zero](./images/2026-12-20-ridge-racer-depth-tail/before.png)

![After, Ridge Racer on the starting straight with the speedometer at zero](./images/2026-12-20-ridge-racer-depth-tail/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-20
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
