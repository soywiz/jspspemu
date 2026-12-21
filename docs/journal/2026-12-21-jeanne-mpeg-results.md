# Complete MPEG requests before resuming the movie thread

## Problem

The US edition of Jeanne d'Arc could skip its opening movie without input. The periodic interrupt at 0x08808da4 tried to release user_main. In one run a release succeeded inside sceMpegGetAu, with no YCbCr decodes by vblank 635. Another run interrupted a decode. Protecting the movie waits alone did not solve the separate freeze at the cathedral. That required correcting the remote draw wait in dc22e5e6.

## Change

Both the access unit wrapper and the AVC decode wrapper now preserve the internal status of the underlying wait. An ordinary guest release cannot interrupt the HLE call before it writes the result. The cancel hooks still exist for teardown. Display and vblank waits retain their existing semantics.

PPSSPP cde820ca0632f70551369189e8f29146da5858c1 uses hleDelayResult in Core/HLE/sceMpeg.cpp for GetAvcAu and AvcDecodeYCbCr and rejects guest releases of WAITTYPE_HLEDELAY in Core/HLE/sceKernelThread.cpp. Jpcsp 00ac4d6daedd89c0492093ae83fb0d3d819af414 delegates YCbCr decoding to sceVideocodec with AfterVideocodecDecodeYCbCrAction in src/jpcsp/HLE/modules/sceMpeg.java.

## Verification

Both release assertions failed on the old implementation. The build, 528 unit tests, four server checks and 36 PSP media and thread cases passed. In a new trace through vblank 1093, 499 AVC YCbCr calls completed successfully and no MPEG wait was released. A separate cold boot without instrumentation at 4× displayed SCE at about seven seconds, Level 5 at fourteen seconds and the cathedral at twenty-two seconds.

Later movies and audiovisual synchronization remain unverified.

## Screenshots

Chrome at 4× with both workers, about 9–10 seconds after cold boot without input. The earlier run had already skipped to the title. The new run is still playing the Japan Studio logo.

![Before, Jeanne d’Arc cold boot during the opening logos](./images/2026-12-21-jeanne-mpeg-results/before.png)

![After, Jeanne d’Arc cold boot during the opening logos](./images/2026-12-21-jeanne-mpeg-results/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

> jeanne d'arc no arranca

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
