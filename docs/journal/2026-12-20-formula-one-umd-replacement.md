# Resolve UMD replacement controls during Formula One 06 startup

## Problem and investigation

Formula One 06 (Europe, UCES00238) remained black at zero FPS. [PPSSPP's timing flag](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/assets/compat.ini#L798-L801) made disc latency a plausible suspect. The only running game thread instead slept at `0x08876584`. It checked the drive, activated it, waited for readability and called the import at `0x08ae7de4`. Its return value was `0x8002013A` (library not linked). The error branch slept for 100,000 microseconds and retried. The loader knew the name of NID `0x87533940` but the module did not export it.

## Change

Implement `sceUmdReplaceProhibit` and `sceUmdReplacePermit` on the UMD module. The drive starts locked and repeated requests succeed without toggling its activation state, as in [PPSSPP](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/Core/HLE/sceUmd.cpp#L622-L644). Follow [Jpcsp](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/HLE/modules/sceUmdUser.java#L454-L470) for the not-ready error on an unreadable drive. The flag is ordinary per-module state. This does not add a host disc-change UI. No title check, drive delay or frame cap changed.

## Verification and limits

- Before the change the regression failed to resolve the imports. It now verifies the NIDs through the module manager, guest return register, initial state, repeated calls, drive status and the failed lock after deactivation.
- Build, 418 unit tests, the isolated-server check and 20 targeted PSP UMD and file tests passed.
- Two cold boots in isolated Chrome reached language selection. The second used the uninstrumented player at 2× and displayed 60 FPS there. The opening film, title and profile creation ran. Choosing Quick Race then stopped the display on the race menu at 0 FPS. That is a separate issue after startup.

## Screenshots

Cold boots of the same European image, before and after registering the imports. The first capture followed a nine-second wait. The second followed a ten-second wait. No controller input was sent after loading.

![Before, Formula One 06 cold boot before selecting a language](./images/2026-12-20-formula-one-umd-replacement/before.png)

![After, Formula One 06 cold boot before selecting a language](./images/2026-12-20-formula-one-umd-replacement/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-20
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
