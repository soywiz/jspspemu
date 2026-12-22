# Copy decoded AVC pictures to the player's display buffer

## Problem

The opening movies in Coded Arms Contagion (Europe) displayed solid green. Chrome traces showed decoded 480 × 272 pictures rotating through three buffers. Color conversion always read a fourth buffer, with empty luma and chroma planes yielding RGB (0, 135, 0). The game imports sceMpegAvcCopyYCbCr between those operations.

## Change

Implemented NID 0x0558B075 for the external YCbCr buffers supported by [sceMpeg](../../src/hle/module/sceMpeg.ts). [PPSSPP](https://github.com/hrydgard/ppsspp/blob/ee224a78aaec4f103eb1fc0cc41f6273b3336f10/Core/HLE/sceMpeg.cpp#L1946-L1958) acknowledges the call without moving pixels. That would have left our display buffer empty. [Jpcsp](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/HLE/modules/sceMpeg.java#L824-L918) copies the planes and updates the destination header. We validate all eight planes before writing, preserve the destination pointers and invalidate the updated ranges. The decoder can reuse the original picture immediately.

## Verification and limits

The new import test failed before implementation. It checks a bad final plane, unequal column sizes, independent storage and conversion after clearing the source. The build, 588 unit tests, 11 server tests and all 15 MPEG and PMF fixtures passed. A fresh launch in Chrome played the opening logos and reached profile creation. Internal picture indices and planar conversion modes remain outside the external buffer path.

## Screenshots

Chrome at 4×, 2.87 seconds after accepting English from a cold start on both builds. The first logo now replaces the green frame.

![Before, Coded Arms Contagion opening movie](./images/2026-12-22-contagion-avc-frame-copy/before.png)

![After, Coded Arms Contagion opening movie](./images/2026-12-22-contagion-avc-frame-copy/after.png)

## Execution metadata

- Date — 2026-12-22
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
