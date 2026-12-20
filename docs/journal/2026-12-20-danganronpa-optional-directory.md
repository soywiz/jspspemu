# Recognize an absent optional directory during Danganronpa startup

## Problem

The translated CHD opened with a fresh Memory Stick. Before the Spike logo, Danganronpa called `sceIoDopen` twice on `ms0:/PSP/SAVEDATA/NPJH50515INST/`. Each probe produced a red FileNotFoundError stack. The menu highlighted New Game and the game advanced through the movie and into the classroom. Treating the directory as present could select an install that does not exist.

## Change

Report a typed VFS file-not-found result for `sceIoDopen` at debug level and keep the original PSP error code. Other storage failures still log their error. [PPSSPP](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/Core/HLE/sceIo.cpp#L3094-L3111) returns file-not-found when the listing is absent and [Jpcsp](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/HLE/modules/IoFileMgrForUser.java#L3361-L3379) does the same on its VFS path.

## Verification and limits

- The storage test found one unexpected console error before the change. It now checks the negative path with an empty StorageVfs and verifies that a simulated I/O failure still reaches the error logger. The build, server check, 397 unit tests and all 14 enabled PSP I/O cases passed.
- A clean Chrome boot of the updated player made the same two directory requests, emitted zero console errors and reached the animated logo at 60 FPS. This only changes diagnostics. No directory is created, and ordinary file opens and untyped backend exceptions retain their existing handling.
- In the first classroom the clock hotspot worked at 1× and 4×. Its close-up looked nearly transparent at both resolutions, even with precise blending enabled. That rendering observation is independent of the directory check.

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-20
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
