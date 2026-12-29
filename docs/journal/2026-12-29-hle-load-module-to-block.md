# Load plain PRX modules into a caller-owned block

## Problem

`sceKernelLoadModuleToBlock` resolved to an unimplemented import. Jpcsp loads at the block base and estimates the split from the module size. The 6.60 firmware requires a kernel caller, checks the file's device with an ioctl, supports both placement directions, and returns any remainder through the caller's pointer. The module unload routine leaves the caller's allocation alive. [Jpcsp loader](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/HLE/modules/ModuleMgrForKernel.java#L137) · [uOFW syscall](https://github.com/uofw/uofw/blob/master/src/kd/modulemgr/loadModule.c#L1923) · [uOFW unload](https://github.com/uofw/uofw/blob/master/src/kd/modulemgr/modulemgr.c#L123)

## Change

The nine firmware NIDs now dispatch to the kernel loader. It validates the guest parameters, opens the file with the firmware flags, and requires a grant from the VFS entry before reading a plain PRX. The loader reuses ELF linking and relocation within the caller's original allocation. It splits the allocation after successful relocation, returns the remainder UID or the split error for an exact fit, and preserves caller ownership on unload. If linking or validation fails after writing memory, the original bytes and output pointer survive. [Firmware NID families](https://pspdev.github.io/psplibdoc/modules/modulemgr.prx_ModuleMgrForKernel.html)

The built-in filesystems do not provide the permission command for this API. A fixture-backed device exercises the positive path through the same guest syscall and asynchronous file path as the normal loader. Signed and encrypted module loads, the firmware module override path, and the behavior of physical PSP devices remain open. The audit has 500 pending pairs in 101 libraries, with 295 explicit unimplemented registrations, 205 partial exports, and zero unregistered candidates. The original NID moved from unimplemented to partial. The eight companion aliases are new partial rows.

## Verification

- The previous revision fails the guest test because its firmware aliases do not resolve. The new test checks all nine aliases, actual REL1 relocation and execution in the destination allocation, exact-fit behavior, an invalid image after RAM writes, invalid caller parameters, device rejection, and the state of both memory blocks after unloading.
- The first fixture used the stack for the fifth argument and passed an invalid option pointer. The guest syscall consumes that argument from register t0, so the corrected fixture sets the register before starting the thread.
- The headless Node CLI runs a standalone kernel ELF. On all three engines it verifies argument errors and a permission rejection from the built-in Flash0 VFS, with the original memory and output word intact.
- A persistent snapshot restored into a fresh emulator preserves both caller block UIDs after the loaded module is unloaded. The build, 1,427 unit tests and 14 serving checks passed. Seven captured PSP cases in the module loader, lifecycle and SysMem suites passed on each engine.

## Execution metadata

- Date — 2026-12-29
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
