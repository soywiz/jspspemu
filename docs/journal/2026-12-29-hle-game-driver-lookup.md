# Resolve custom firmware lookups for registered PSP I/O drivers

## Problem

PPSSPP identifies `sctrlHENFindDriver` as an import of the `chfont.prx` CLANNAD translation module. Jpcsp lists the export as unimplemented. ARK-5 returns a live `PspIoDrv` descriptor and falls back from `msstor` and `msstor0p` to their corresponding eflash names on a miss. [PPSSPP title notes](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/sceKernelModule.cpp#L3770) · [Jpcsp export](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/HLE/modules/SystemCtrlForKernel.java#L104) · [ARK-5 lookup](https://github.com/PSP-Arkfive/ARK-5/blob/14555ded750776e05b5915a2da2e34586e1f7043/SystemControl/src/sctrl_hen.c#L82)

## Change

`SystemCtrlForKernel/0x78E46415` returns the original descriptor for a guest-registered driver by case-insensitive name, with both ARK-5 fallbacks. I/O dispatch reads the current function table from that descriptor so callers can replace it from guest code. The built-in VFS devices use emulator-side objects and have no guest descriptor. The audit therefore keeps this import partial. It contains 515 pending pairs in 102 libraries, with 293 explicitly unimplemented, 222 partial and zero unregistered.

## Investigation notes

An initial attempt used a negative `IoInit` result to reject registration, following the error branch in the uOFW reconstruction. The captured PSP trace shows `IoOpen` running after `IoInit` returns `-1`, followed by `IoExit` when the test calls `IoDelDrv`. The fixture discards both syscall return values. The existing emulator lifecycle was preserved. [uOFW I/O manager](https://github.com/uofw/uofw/blob/master/src/kd/iofilemgr/iofilemgr.c#L1375) · [Driver fixture](../../data/pspautotests-disabled/tests/io/iodrv/iodrv.c) · [PSP driver capture](../../data/pspautotests-disabled/tests/io/iodrv/iodrv.expected)

## Verification

- The three new VFS regressions failed on the previous revision at the unresolved lookup. All 29 VFS tests pass with the change. The guest cases cover kernel permissions, missing names, case folding, both fallbacks, table replacement, driver removal and save-state restore.
- A standalone guest ELF returned `Driver lookup verified` through the Node headless entry point on dynarec, interpreter and Wasm. It checks the original pointer, updates the table from MIPS and dispatches a guest `Devctl` before removing the driver.
- The production build, all 1,441 unit tests and 14 serving checks passed. The captured `io/iodrv/iodrv`, `io/async/async`, `io/file/file` and `io/fatmsdevctl/fatmsdevctl` cases passed on all three engines. The CLANNAD patch and its access to built-in devices remain unverified.

## Execution metadata

- Date — 2026-12-29
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
