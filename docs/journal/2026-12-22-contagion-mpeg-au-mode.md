# Let the guest movie player change MPEG stream mode

## Problem

After choosing a language in Coded Arms Contagion (Europe), the game kept the display black. Its player called the missing sceMpegChangeGetAuMode import on a stream registered by HLE. The guest MPEG library could not use that handle and the player never requested video frames.

## Investigation

Routing jkPsmfPlayer to scePsmfPlayer reached the title quickly but skipped the movies. The creation arguments were width, height and priority, where the standard player expects a buffer address, size and priority. Keeping the original player and tracing MPEG calls showed it switching between skip and decode before requesting video.

## Change

Implemented NID 0x9DCFB7EA in [sceMpeg](../../src/hle/module/sceMpeg.ts). [PPSSPP](https://github.com/hrydgard/ppsspp/blob/ee224a78aaec4f103eb1fc0cc41f6273b3336f10/Core/HLE/sceMpeg.cpp#L1837-L1856) validates the stream and both modes. [Jpcsp](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/HLE/modules/sceMpeg.java#L1963-L1981) stores the mode in bit zero at offset 48. A skipped unit is consumed and reports its size and timestamps without keeping its payload for the decoder.

## Verification and limits

The new import test failed before the change. It covers invalid calls, unrelated flag bits, a flush, two consecutive skips and resumed decoding. The build, 587 unit tests, 11 server tests and all 16 enabled MP4, MPEG and PMF fixtures passed. In Chrome the game opened KONAMI.PMF and decoded 480 × 272 images into rotating buffers. Presentation still reads a separate empty buffer. This step only fixes stream selection.

## Execution metadata

- Date — 2026-12-22
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
