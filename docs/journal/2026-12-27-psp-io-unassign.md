# Assign and release PSP filesystem aliases

## Problem

Fired Up calls `sceIoUnassign` on `pfat0:` during startup, then assigns it to the Memory Stick filesystem `fatms0:`. The first call produced an unresolved-import dialog. The existing assignment returned success, but the game's subsequent `pfat0:` opens failed with `ERROR_KERNEL_NO_SUCH_DEVICE`.

## Change

`sceIoAssign` records a guest alias for a mounted filesystem. `sceIoUnassign` removes the alias, leaving the backing device and existing file descriptors available. An asynchronous open uses the device selected when it was queued. Read-only assignments reject write opens and filesystem mutations. This follows the alias lookup and idempotent removal in Jpcsp, which identifies the same Fired Up path. PPSSPP accepts both calls without registering an alias. [Jpcsp file manager](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/HLE/modules/IoFileMgrForUser.java#L898) · [PPSSPP file manager](https://github.com/hrydgard/ppsspp/blob/29f0a23d470b160606fe0c25f0f663baa3b8d226/Core/HLE/sceIo.cpp#L881)

## Verification

- The regression test failed before the NID was registered. It now covers the kernel and user import names, reassigning the alias, preserving an open handle and a queued open after unassignment, and write protection on a read-only alias.
- The build, 688 unit tests, 12 local server tests, and the `io/async/async`, `io/file/rename`, and `umd/io/umd_io` integration fixtures passed.
- Fired Up called both imports twice during a Chromium startup. The accesses through `pfat0:` succeeded. The game created its 276-byte data file and could read its 1,489-byte profile. A second boot reached the same title sequence without the unresolved-import dialog.

![Fired Up startup with the unresolved sceIoUnassign dialog](images/2026-12-27-psp-io-unassign/before.png)

![Fired Up startup after the alias calls succeed](images/2026-12-27-psp-io-unassign/after.png)

Both captures are from the same title sequence at 4× and about 14 seconds of guest time.

## Execution metadata

- Date: 2026-12-27
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
