# Avoid GE stalls for palette reads outside the draw scissor

## Problem

The European Ridge Racer ran at about 6 FPS on the starting straight of Seaside Route 765. An early profile recorded 457 canvas downloads in 1.9 seconds during palette loads. The speedometer can use a dynamically drawn palette, so treating all palettes as static would be unsafe. [PPSSPP's compatibility notes](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/assets/compat.ini#L1621-L1630) document mixed CPU and GE entries. Changing the texture filter would still leave these synchronizations in place.

## Investigation and change

Most expensive loads read 64 bytes at byte 960 of a 1,024-byte row. The scissor ended at pixel 479 of a 512-pixel, 16-bit buffer. The queued draws could not reach those palettes. Both [PPSSPP](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/GPU/Common/FramebufferManagerCommon.cpp#L434) and [Jpcsp](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/graphics/VideoEngine.java#L5267-L5269) include the rightmost scissor pixel.

Track the widest row reached by queued draws sharing a base and pitch. Skip the barrier only for reads wholly beyond that edge within one row of every overlapping target. Keep the existing conservative bounds for uploads, depth, mixed pitches, wrapping sprites on narrow targets and reads crossing rows. Palette loading and snapshot contents are unchanged.

## Verification and limits

- The new 16-bit and 32-bit test failed at the first palette check before the fix. It covers an uncached alias, the last visible byte, crossing rows, widening and narrowing the scissor, changing pitch and an overlapping upload. The build, 407 unit tests, isolated-server test, 43 WebGPU tests and 27 PSP graphics fixtures passed.
- In the same Chrome session with the car stationary, toggling the overlap check twice gave 10 and 10 presentations with full-pitch checks versus 47 and 49 with row bounds in roughly 1.85 seconds each. Palette downloads fell from 354 and 334 to 47 and 49. One palette download and another read for a texture gap still occurred per presentation.
- After restarting the race the car accelerated to 106 km/h and braked to zero. The speedometer, tachometer, map and rear view remained visible. The counter showed 30 FPS during acceleration and 18 during braking. Performance in traffic and other courses remains open.

## Screenshots

Chrome at 2×, same course, starting lane and car stopped before the timing line on separate runs. The lap record differs between runs. The screenshots check the HUD and mirror. Timing comes from the measurements above.

![Before, Ridge Racer on the starting straight with the speedometer at zero](./images/2026-12-20-ridge-racer-palette-barriers/before.png)

![After, Ridge Racer on the starting straight with the speedometer at zero](./images/2026-12-20-ridge-racer-palette-barriers/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-20
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
