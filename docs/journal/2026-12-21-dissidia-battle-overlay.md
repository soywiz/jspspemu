# Recheck changed code after a PSP instruction cache flush

## Problem

After loading a Dissidia 012 profile, ffst_thread jumped into data and stopped on instruction 0x00000001. The failing PC varied. Tracing dispatch showed code near 0x08B2394C returning to values from the stack. The menu and battle overlays shared the same address. The game loaded 0x185AB0 bytes starting at 0x089DD4C0 and invalidated only 0x4000 bytes.

## Change and investigation

A temporary full flush let the tutorial start but threw away unchanged code on every transition. Both UtilsForUser and UtilsForKernel now invalidate the requested range and check the remaining translated blocks against memory when the request covers at least the 16 KiB instruction cache. This reuses the check performed after restoring a state. Loader ranges and smaller guest requests stay selective.

[PPSSPP](https://github.com/hrydgard/ppsspp/blob/ee224a78aaec4f103eb1fc0cc41f6273b3336f10/Core/MIPS/MIPS.cpp#L582-L613) also checks for modified blocks after a full-sized guest request. [Jpcsp](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/Allegrex/compiler/RuntimeContext.java#L1374-L1385) checks beyond a 0x4000-byte range.

## Verification and limits

The linked-target regression originally produced 4 instead of 10. The build, 532 unit tests, four server checks and cpu/icache/icache passed, including a WebAssembly run of the fixture. The full interpreter run was still in progress at publication. In Chrome with the default workers and JavaScript backend, the European disc loaded its profile, started the battle, accepted movement and attacks and restored slot 4. The tutorial ran at 30 FPS and the fight around 20 FPS during concurrent tests. Further performance and sound checks remain. Rechecking translated words costs time on large game requests.

## Screenshots

Same European profile and Chrome settings at 4×. Confirm loading twice from the title. The original build stopped before the intro. The corrected build reaches the tutorial after skipping the movie with Start.

![Before, Dissidia 012 after loading the profile](./images/2026-12-21-dissidia-battle-overlay/before.png)

![After, Dissidia 012 after loading the profile](./images/2026-12-21-dissidia-battle-overlay/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
