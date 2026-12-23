# Restore planar video output in Monster Hunter Portable 3rd HD

## Problem and evidence

After the RAM fix, both the opening movie and the new hunter's journey played on a black screen. Sampling the read, video and audio threads first suggested a possible event wait. The ring continued to advance and the game eventually reached the hot spring. The decoder was producing frames.

The CPU worker trace showed sceMpegAvcQueryYCbCrSize in mode 2 for 480×272. Returning zero bytes caused the guest to initialize a null descriptor. The import table also showed an unresolved sceMpeg NID 0xF5E7EA31. The game used neither a conventional RGB decode nor the ordinary tiled-buffer color conversion.

## Change

Jpcsp 00ac4d6d (sceMpeg.java, copyYCbCr and sceMpegAvcConvertToYuv420) describes a 128-byte mode 2 descriptor with a picture index at offset 48. PPSSPP ee224a78 (Core/HLE/sceMpeg.cpp) confirms the conversion import and the packed width/height result.

- Keep indexed decoded pictures on the MPEG session for mode 2. Clear the output slots on flush and reset. Also support copies to tiled buffers and RGB presentation from a referenced picture.
- Implement mode 3 planar allocation and initialization. Export the original Y, Cb and Cr planes in sequence. For guest-owned mode 1 buffers, read back the tiles so guest writes remain visible. Check output capacity before writing.

## Verification

The new regression failed on the mode 2 size query before the change. The final build passed 646 unit tests, 12 browser/server tests and all 35 enabled MPEG and PSMF player integration cases. The regression exercises the actual syscall, both storage layouts, plane ordering, slot bounds, and a short destination.

Chrome with WebGPU at 4× displayed the cold opening at 30 FPS. Both captures are from the same 57,161,728-byte movie without input, at the same audio offset (11,144,154). The video read positions were 10,731,570 and 10,753,983 bytes, so the exact presentation instant may differ slightly.

![Black movie before mode 2 support](images/2026-12-23-mpeg-planar-output/before.png)

![Opening movie with planar output](images/2026-12-23-mpeg-planar-output/after.png)

Saving and restoring slot 2 during the movie resumed moving pictures. Loading Hunter from the game menu also played the 32,313,344-byte story movie and reached the playable hot spring at 30 FPS. Moved this disc to ingame.

## Remaining risks

Only the standard 480×272 output was checked against this game. The fourth argument to the conversion import was zero in the trace. Unusual stride padding and the lifetime of indexed pictures across mixed decode modes still need a hardware comparison.

## Execution metadata

- Date — 2026-12-23
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
