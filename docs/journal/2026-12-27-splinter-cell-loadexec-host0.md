# Resolve device-relative host0 paths after LoadExec

## Problem

Splinter Cell Essentials (ULES00281, 2.00) loads `SPLINTERCELL_M.PRX` after the intro. The replacement program opens configuration files through paths such as `host0:CORE.INT`. The emulator treated these as names in the empty host filesystem. Testing both disc entry points reached the same replacement module and reproduced the failure.

## Change

Record the replacement executable's directory at `sceKernelLoadExec` and use it to resolve device-relative `host0:` paths. Ordinary relative paths continue to use the guest thread's directory. Paths beginning with `host0:/` still resolve on the host filesystem. LoadExec forwards the original argument bytes. Jpcsp documents this host path convention, and both reference emulators forward the explicit argument block. [Jpcsp LoadExec](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/HLE/modules/LoadExecForUser.java#L87-L107) · [Jpcsp path resolution](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/HLE/modules/IoFileMgrForUser.java#L850-L872) · [PPSSPP LoadExec](https://github.com/hrydgard/ppsspp/blob/master/Core/HLE/sceKernelModule.cpp)

## Verification

The regression loaded a replacement PRX through the normal runtime and previously read the host copy where it expected the disc copy. With the change, it reads both a configuration file beside the module and a data file in the parent directory, while the rooted host path still returns its own file. Build, 699 unit tests and 12 serving tests passed after updating from main.

A cold launch in Chrome at 4× now opens `host0:CORE.INT` from the disc and runs farther after replacing the executable. It later probes `DATAPSP/ANIMATIONS/03_1_1_YUGOSLAVIA.UNR`, which is absent from this ISO, followed by a jump to address zero. The relevant level names exist under other formats and directories, so the file probe alone does not establish the next failure's cause. The image remains in `@untested`.

## Execution metadata

- Date — 2026-12-27
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
