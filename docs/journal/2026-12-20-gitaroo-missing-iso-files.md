# Distinguish a missing UMD file from a disc I/O failure

## Problem

Gitaroo Man Lives! (Europe) stayed on black after starting its movie threads. Unresolved codec imports looked relevant, but the live main thread repeatedly slept at 0x089445C8. It retried opening `disc0:/PSP_GAME/USRDIR/DATA/TEX/E/CAPTION/INTRO/OP_01.GIM` once per second. The directory tree did not contain that optional caption. The caller at 0x089445AC checks for 0x80010002. Its asynchronous result was 0x80010005.

## Change

The ISO reader now exposes a lookup that returns undefined for missing directory entries. The VFS converts only that case to FileNotFoundError, including when resolving a restored file. Existing callers of Iso.get still receive an exception. Out-of-range sector requests still fail separately. PPSSPP `Core/FileSystems/ISOFileSystem.cpp` (cde820ca) and Jpcsp `IoFileMgrForUser.java` (00ac4d6d) report FILE_NOT_FOUND for an absent disc file.

## Verification and limits

The async-open regression failed with 0x80010005 before the change. It checks the missing file, an invalid sector, collection and release of failed handles and a valid open afterward. The build, 448 unit tests, server check and 20 PSP I/O and UMD tests passed. The intro reached 30 FPS and the title reached 59 FPS. Pressing Start opened the main menu, where a separate profiling sample measured 24,000 full-size framebuffer copies over five frames. Gameplay and that performance issue need separate checks.

## Screenshots

Cold launches of the same European disc with both workers and no input. About ten seconds after launch the fixed build was playing the opening animation.

![Before, Gitaroo Man Lives cold launch](./images/2026-12-20-gitaroo-missing-iso-files/before.png)

![After, Gitaroo Man Lives cold launch](./images/2026-12-20-gitaroo-missing-iso-files/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

> gitaroo tampoco

## Execution metadata

- Date — 2026-12-20
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
