# Restore guest import targets when switching between a movie and the menu

## Problem

Gitaroo Man Lives! (Europe, ULES00383) entered its tutorial when I loaded slot 3 after the startup movies ended. Loading the same Single Play menu while a startup movie was still playing and then accepting a name stalled on black at zero FPS.

## Investigation

The player thread stopped in an assertion at `0x08958cd8` following `ReadParseHeaderFromFile()`. The file contained a valid PSMF0014 header, the stream size was 5,171,200 bytes and the ring buffer had not started filling. The unresolved imports reported at launch were misleading. The game loads a real guest library later. Its four scePsmf exports were available but the SetPsmf call at `0x089b6c04` still contained the fallback syscall. The loader already thought it had written the jump.

The main executable stays live as the symbol provider while snapshots rewind the registered modules and RAM. A restored menu had no movie library but still remembered all four jump targets from the previous movie. The loader skipped linking, or treated the restored fallback as a guest patch. [PPSSPP](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/Core/HLE/sceKernelModule.cpp#L780-L790) revisits imports after module state loads. [Jpcsp](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/Loader.java#L1272-L1300) resolves deferred stubs against the available exports.

## Change

Rebuild the main ELF's cached targets from the restored module table at the snapshot boundary for both in-memory and persistent saves. Leave the saved instructions and the existing protection for guest hooks intact. The game can load, unload and relocate its own PRX files again. The save format stays unchanged.

## Verification and limits

- Added both restore directions to the synthetic import/export test. The first reload previously left opcode 0 instead of jump opcode 2. Build, 502 unit tests, 2 server checks and 46 PSP module and movie cases passed after the fix.
- Repeated the cold restore with Chrome, 4× rendering and both workers. The four imports now contain jumps and the MPEG ring filled. The movie supplied all 563 audio callbacks over twelve seconds. An uninstrumented launch also produced 132 distinct frames in 4.41 seconds without alternating images.
- Restored the rhythm tutorial from disk in slot 2. Analog direction, trace line color, pause and resume worked. Earlier play measured 167 frames in 5.55 seconds with steady audio across three channels. Saving during play could briefly interrupt those channels. Moved this disc to `perfect` for the tested scenes. Later songs and states already saved inside the assertion remain unverified.

## Screenshots

Both runs restore slot 3 during the opening movies, choose Single Play, enter rock and wait 4.2 seconds after confirming. The earlier build holds a black screen indefinitely. The fixed build is already playing the bedroom sequence.

![Before, Gitaroo Man Lives opening story after accepting the player name](./images/2026-12-21-guest-import-restore/before.png)

![After, Gitaroo Man Lives opening story after accepting the player name](./images/2026-12-21-guest-import-restore/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

> gitaroo tampoco

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
