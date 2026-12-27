# Preserve video memory across PSP LoadExec

## Problem

Splinter Cell Essentials passes startup data through EDRAM to `SPLINTERCELL_M.PRX`. A new runtime cleared that region before starting the replacement executable. The game took a fallback path that probed for loose development assets and eventually jumped to address zero. PPSSPP 2.0.2 kept the disc mounted and loaded the same executable, which read the menu assets and played through to the title menu.

## Change

Preserve the 2 MiB of EDRAM across `sceKernelLoadExec`. Flush pending writes in the remote GE before taking the copy. Restore the bytes before starting the new runtime's devices and threads. A fresh boot still clears EDRAM along with the rest of memory.

## Investigation

- The interpreter and JavaScript recompiler both hit the invalid call, with the same return address. Forcing the initial `EBOOT.BIN` instead of `BOOT.BIN` reached the same failure.
- Preserving EDRAM alone exposed the loading screen and advanced startup. The guest still needed the device-less path correction in `4e50fd94` to enumerate its asset directories. With both fixes, it opened the same raw disc extents seen in the reference trace, reached the main menu, and accepted profile input.

## Verification

- The LoadExec regression failed when the new executable read zero from EDRAM. It passed after the fix, including checks that CPU RAM is cleared and that a subsequent fresh boot clears EDRAM.
- All 700 unit cases, all 12 isolated-server cases, and the `modules/loadexec/loader` PSP autotest passed. The browser build succeeded.
- In Chrome with WebGPU at 4×, the rebuilt worker reached the interactive profile screen. The preceding isolated build with the same EDRAM preservation also created a 546 KB game save. A black screen occurred after leaving the save dialog, so the first mission and its performance remain unverified.

## Execution metadata

- Date 2026-12-27
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
