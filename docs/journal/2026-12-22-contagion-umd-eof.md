# Allow UMD reads through the end of a packed file

## Problem

Coded Arms Contagion (ULES00718) printed startup error 50 and exited before the language menu. It opened `STARTUP.SBF` successfully, read a 20-byte header and a four-byte offset, then retried the same rejected read ten times. The final block explicitly requests `0x10000000` bytes. The preceding blocks use differences between offsets. This ruled out a corrupt count from the CPU backend.

## Change

Both forms of `sceIoRead` now bound disc transfers to the remaining bytes before validating the destination. A read at or beyond EOF returns zero after argument validation. Keep counts in sectors for raw devices and use the bounded byte count for asynchronous timing. Memory Stick operations, guest drivers and writes retain their previous checks.

[PPSSPP limits the transfer to valid memory](https://github.com/hrydgard/ppsspp/blob/ee224a78aaec4f103eb1fc0cc41f6273b3336f10/Core/HLE/sceIo.cpp#L1225-L1240). [Jpcsp bounds disc requests at EOF](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/HLE/modules/IoFileMgrForUser.java#L2176-L2193). Here the destination must still fit all the bytes actually available. Truncation at the end of guest RAM remains untested on hardware.

## Verification

- The new ISO regression initially returned the illegal-address error for a valid 37-byte tail. It now verifies byte and sector reads, synchronous and asynchronous results, cursor, buffer boundary, EOF, negative length and null pointer handling.
- Build, 586 unit tests, 11 server checks and 20 PSP I/O and UMD tests passed.
- A Chrome run with the bounded reads reached the language screen at 20 FPS. Selecting Spanish revealed a separate stall in the movie library at the first PMF.

## Execution metadata

- Date — 2026-12-22
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
