# Read resident MPEG packets before reporting an empty stream

## Problem

The Spanish Ratatouille disc sometimes reached its menu after only a fraction of a second per opening clip. One boot decoded 0, 0, 1, 171 and 0 pictures from the five clips. Other boots played a different subset. A new one-sector fixture containing a complete ATRAC unit and two AVC slices returned `0x80618001` for the first audio request. Advancing PSP time to the syscall deadline did not give native JavaScript promises a turn.

## Investigation and change

[PPSSPP](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/Core/HLE/sceMpeg.cpp#L1631-L1718) checks packet availability and delays the successful call. [Jpcsp](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/HLE/modules/sceMpeg.java#L2216-L2258) looks up the first stream packet. Waiting just for video left our audio call reporting no data. Waiting on both native promises played the clips, but the first one took 29 seconds.

Use the same packet parser for files and the ring. It yields only when the source needs asynchronous I/O. Reads from guest RAM can now finish within a PSP turn. Keep the existing PSP wait for a newly found unit. A null sector still suspends the reader until a refill. Eagerly fetching a second unit freed a split sector too early. Removing read-ahead entirely pinned the final sector in the multilingual test. Queue speculative work on the emulator scheduler and read on demand if it has not run yet.

## Verification and limits

- The new fixture failed before the change. The build, 386 unit tests, isolated server, six persistent media tests and 35 MPEG and PSMF Player PSP fixtures passed.
- A cold Chrome boot without input decoded 175, 334, 110, 171 and 163 pictures and reached the menu. The first file contains 240 AVC pictures and 175 audio units. The game still finishes audio early during busy loops and misses later pictures. That timing issue is separate from recognizing available packets.
- While following up on [the music investigation](./2026-12-20-ratatouille-audio-clock.md), we found that 780 decoded music blocks matched direct decoding. After aligning by 4,092 stereo frames, 779 consecutive output blocks matched as well. The first block differed at startup. Rounding host timestamps to index 1,734 audio callbacks duplicated 95 indices and left 95 empty. Replaying in delivery order removed the apparent periodic distortion. No change to the ATRAC synthesizer was warranted by this recording.

## Screenshots

Same clean profile, disc, screen size and default settings at 18.1 seconds after focusing the player. No buttons were pressed. The earlier build had skipped the opening sequence. The updated build was showing the second movie.

![Before, Ratatouille opening at 18.1 seconds after launch](./images/2026-12-20-ratatouille-mpeg-startup/before.png)

![After, Ratatouille opening at 18.1 seconds after launch](./images/2026-12-20-ratatouille-mpeg-startup/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-20
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
