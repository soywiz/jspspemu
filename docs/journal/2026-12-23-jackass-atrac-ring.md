# Live ATRAC ring reads during the Jackass countdown

## Problem

After the [CLUT32 band change](2026-12-23-jackass-clut-bands.md), Pachinko Precipice reached the countdown but stopped there. The FMOD thread called both `sceAtracDecodeData` and `sceAtracGetRemainFrame` 13,800 times in 1.25 seconds. The GE was idle. The decoder reported internal error `0x20b` and stayed at audio byte 122,640.

## Investigation and change

A 122,880-byte ring contains the 164-byte header, 219 complete packets of 560 bytes and the first 76 bytes of the next packet. Checking the ISO ruled out damaged audio. The next 1,120 bytes in guest RAM matched the disc exactly. The decoder's private copy matched the 76-byte tail, then diverged and contained 1,037 different bytes in that sample. The guest can complete the refill after announcing the available space to ATRAC.

PPSSPP `ee224a78` in `Core/HLE/AtracCtx2.cpp` uses the live stream offset at decode. Jpcsp `00ac4d6d` in `sceAtrac3plus.java` reads from the input buffer's current address. The HLE now keeps a view into guest RAM and decodes each complete packet at the physical ring cursor. Submission and seek update availability without copying compressed bytes. States with the old private ring rebind to PSP memory on the first primary packet. The logical file position, loop and secondary-buffer handling remain separate.

## Verification

- A regression in `test/hle/atracTest.ts` registers a refill before completing the write and compares three decoded frames with a full-file decoder. It failed on the wrapped packet before this change and passes now.
- Build, 653 unit tests, 12 player/server tests and all 20 enabled PSP ATRAC cases passed, including SAS streaming, resets and second buffers.
- Chrome WebGPU at 4× loaded slot 4 saved during the 0 FPS stall. The audio cursor reached bytes 174,720 and 258,720 with zero codec error. The timer advanced, right tilt worked and the game awarded points. An independent replay from the objectives in slot 3 also crossed the countdown and passed the first wrap.

## Remaining risks

Measured 17.4–17.6 FPS during the stunt. Moved Jackass to `5. slow` and verified all 29 destinations in the batch. Longer playback across the whole soundtrack and other stunts remains unverified.

## Execution metadata

- Date — 2026-12-23
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
