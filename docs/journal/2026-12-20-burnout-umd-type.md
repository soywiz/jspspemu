# Let Burnout Dominator query the UMD disc type

## Problem

The European release stayed black at 0 fps. The first run logged thousands of unhandled `IsoVfs.devctlAsync` calls. With that repeated log suppressed in a temporary trace, `umd0:` received 20,782 calls to `0x01F20001` with no input and eight output bytes. The existing read-ahead hint handles a different command. The game was retrying the disc type query before starting video playback.

## Change

Report a mounted game disc in the second word and leave the first word intact. Share the disc type value with `sceUmdGetDiscInfo`. [PPSSPP](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/Core/HLE/sceIo.cpp#L2076-L2085) checks the output address alignment and size and returns the bad-parameters error on failure. [Jpcsp](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/HLE/VFS/iso/UmdIsoVirtualFileSystem.java#L141-L160) also writes the mounted game type at offset four. Neither requires a size prefix here.

## Verification and limits

- A new test failed on the old generic error path. It checks both UMD aliases, missing, short and unaligned buffers, and preservation of the adjacent words.
- Build, 412 unit tests, server check and 20 PSP I/O and UMD cases passed.
- A cold boot in isolated Chrome reached the intro and profile menu at 30 fps. Selecting Load correctly showed no matching saves. Creating a profile after leaving that dialog stalled on a separate screen, so this step only verifies boot.
- The mounted ISO device represents a game disc. Video and audio UMD types and disc ejection remain outside this path.

## Screenshots

Cold start in Chrome, same disc, settings and viewport, no input. Both captures were requested 8.2 seconds after file selection. The EA intro replaces the black screen.

![Before, Burnout Dominator boot](./images/2026-12-20-burnout-umd-type/before.png)

![After, Burnout Dominator boot](./images/2026-12-20-burnout-umd-type/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-20
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
