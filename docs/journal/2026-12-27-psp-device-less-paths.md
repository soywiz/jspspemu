# Resolve device-less PSP paths from the working directory

## Problem

After the intro, Splinter Cell Essentials uses `sceKernelLoadExec` to start `SPLINTERCELL_M.PRX`. A PPSSPP 2.0.2 trace from the same disc showed the game changing its working directory to `disc0:/PSP_GAME/USRDIR/` and using `sceIoDopen("/")` to enumerate it. JSPspEmu resolved `/` to the disc root, where the game directories are absent.

## Change

Resolve paths without a device prefix against the guest working directory, including paths that begin with `/`. Device-qualified paths such as `disc0:/` still select the device root. Share the normalization with `sceIoChdir`, which already handled leading slashes this way. Jpcsp also appends a device-less path to the working directory in [`IoFileMgrForUser.getAbsoluteFileName`](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/HLE/modules/IoFileMgrForUser.java#L834).

## Verification

- The new ISO regression initially enumerated the disc root through `sceIoDopen("/")`. With the fix, `/` lists `PSP_GAME`'s contents after `sceIoChdir("disc0:/PSP_GAME/")`, `disc0:/` still lists the disc root, and `/PARAM.SFO` opens from the working directory.
- All 700 unit cases and 12 isolated-server cases passed. The `io/directory/directory` PSP autotest passed under Deno 2.9.9.
- The same disc reaches its title menu in PPSSPP. JSPspEmu still stops after `LoadExec` with a call to address zero. Both CPU backends reached the failing call before this change. Preserving video memory or all memory in isolated experiments did not complete startup. The remaining startup failure needs its own diagnosis, and the disc remains in `@untested`.

## Execution metadata

- Date 2026-12-27
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
