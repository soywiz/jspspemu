# Pace blocking UMD reads in Aces of War

## Problem

The European release (ULES00590) stopped at the first mission selection while still presenting 60 frames per second. The controller returned Cross and both map files opened. The main thread waited for fade state 3, but the state stayed at 1. The loader completed the 4,284,800-byte map read in roughly 2 ms of guest time and moved on to the 27,520-byte index before the previous transition finished.

## Investigation and change

A delay on blocking disc reads alone allowed the same selection to reach the briefing. [PPSSPP flags the game for UMD timing](https://github.com/hrydgard/ppsspp/blob/ee224a78aaec4f103eb1fc0cc41f6273b3336f10/assets/compat.ini#L1985-L1988) and [models the transfer at 4.2 bytes per microsecond](https://github.com/hrydgard/ppsspp/blob/ee224a78aaec4f103eb1fc0cc41f6273b3336f10/Core/HLE/sceIo.cpp#L1193-L1201). [Jpcsp skips the delay for small blocking reads](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/HLE/modules/IoFileMgrForUser.java#L2270-L2286).

Use the same transfer rate as asynchronous disc reads for blocking UMD reads over 256 bytes. Count the bytes actually returned, subtract elapsed guest time and schedule only the remaining wait. The timer carries the result in the device's original units and uses a registered callback so a state can resume during the transfer. Memory Stick operations retain their existing timing. The change applies across titles.

## Verification

- The 64-sector test initially completed in 0 µs. It now checks both blocking and asynchronous reads through sector and byte handles, plus a short read at EOF where the transfer time has already elapsed.
- Build, 585 unit tests, 11 server checks and all 20 enabled PSP I/O and UMD tests passed.
- In Chrome with JavaScript dynarec and both workers, restored the pre-selection state and saved slot 4 during map loading. Restoring it reached the mission menu. Launched the Type 99 and saved slot 1 in flight. Banking at 4× produced 126 presentations over 252 vblanks in 4.202 seconds, with nonzero audio samples and no canvas downloads.
- Repeated from a cold launch on Normal without restoring a state. The map and index opened 1.049 seconds apart. Reached the cockpit again and presented 144 frames in 4.801 seconds.

## Remaining risks

Large cached blocking reads can make other games load more slowly. This models throughput without seeking. Three unresolved `sceFpu` imports did not stop the tested route. Later missions, audio fidelity and the cadence of the startup logos remain unverified.

## Execution metadata

- Date — 2026-12-22
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
