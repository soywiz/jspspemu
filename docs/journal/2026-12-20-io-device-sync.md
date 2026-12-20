# Resolve the device sync syscall

## Problem

The browser import report for Silent Hill Shattered Memories (ULES01352) still listed `IoFileMgrForUser:sceIoSync:0xAB96437F`. The catalog knew the name, but no callable implementation existed.

## Investigation and change

PPSSPP cde820ca `Core/HLE/sceIo.cpp` and Jpcsp 00ac4d6d `IoFileMgrForUser.java` accept a device name and flag and return success. Register the corresponding firmware 1.50 syscall in `src/hle/module/iofilemgr/IoFileMgrForUser.ts`. Ordinary writes wait for the underlying VFS promise already. A device sync leaves per-file asynchronous results available to the guest.

## Verification and limits

- The first test used the bundled class name and missed the module. Registering the exported name explicitly isolated the missing NID. The new `test/hle/vfsTest.ts` test then failed to resolve the function before the fix and now calls it through guest registers with a Memory Stick device and both flag values.
- Build, 402 unit tests, server check and 14 PSP I/O tests passed.
- This resolves the import. No observed gameplay stall was traced to it. A future write-back VFS would need its own flush mechanism.

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-20
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
