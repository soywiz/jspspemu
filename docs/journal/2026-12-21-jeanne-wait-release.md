# Protect HLE results from periodic thread releases

## Problem

The US edition of Jeanne d'Arc (UCUS98700) never presented a frame. The main thread kept delaying at 0x0882df50 while a text rendering lock stayed set. The unknown imports did not explain this wait. The game reached the first character, U+0030, with a null font handle.

## Change and evidence

An interrupt at 0x08808da4 repeatedly attempted to release the main thread. During the 30 ms library creation delay this replaced the return value of sceFontNewLib with 0x800201aa. The guest then passed the error to sceFontGetNumFontList. Distinguish the explicit guest delay from an internal HLE completion. Protect font I/O and module loads and entry points as well. Terminating a thread can still cancel the work.

PPSSPP cde820ca0632f70551369189e8f29146da5858c1 rejects releases of WAITTYPE_HLEDELAY and WAITTYPE_MODULE in Core/HLE/sceKernelThread.cpp and delays the new library handle in Core/HLE/sceFont.cpp. Jpcsp 00ac4d6daedd89c0492093ae83fb0d3d819af414 also protects internal waits in ThreadManForUser.java but returns a permission error. We follow PPSSPP's not-waiting result. The ordinary guest delay remains releasable as in threads/threads/release.expected.

## Checks and limitations

The new test returned success before the fix instead of 0x800201a6. Build, 518 unit tests, two server checks and 77 PSP tests passed. The browser trace then received 0x08f60060 and opened font 6. Chrome at 4× reached the cathedral title and responded to input. A separate clean-profile run displayed a pale screen for the 19-second sample. Some subsequent transitions can stay dark. Extending protection to MPEG decode waits did not reliably resolve that, so that experiment was removed. Further investigation is needed for intro playback, timing and actual battles. Keep this disc under review. Older snapshots may already contain the corrupted handle.

## Screenshots

Cold starts of the US disc, with both workers and the same display settings.

![Before, Jeanne d’Arc startup at 4×](./images/2026-12-21-jeanne-wait-release/before.png)

![After, Jeanne d’Arc startup at 4×](./images/2026-12-21-jeanne-wait-release/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

> jeanne d'arc no arranca

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
