# Dispatch PSP subinterrupt operations through the guest driver

## Problem

The guest primary interrupt descriptor already carried the suspend and resume callbacks. Registration, release, enable and disable bypassed the rest of the table, and the occurrence query was absent. PPSSPP and Jpcsp leave the public occurrence import unimplemented. The firmware handler calls the driver's occurrence entry and returns the driver's result with CPU interrupts masked. [uOFW callback structure](https://uofw.github.io/uofw/interruptman_8h_source.html) · [Firmware implementation](https://github.com/uofw/uofw/blob/master/src/kd/interruptman/interruptman.c)

## Change

Guest drivers can run callbacks before and after registration and release. A before callback may veto the operation. An after callback sees the new handler state and may roll it back with its return value. Enable and disable propagate the driver result. A successful request updates the emulated handler record, and interrupt delivery through a custom primary remains under that driver's control.

The public occurrence import and the older and 6.60 kernel imports dispatch through the last callback in the table. The kernel permission imports grant or revoke access per slot, and a user registering a handler on a guest-driven line needs a registered user interrupt stack. Releasing the primary removes its guest-owned subhandlers and permissions. The firmware catalog confirms the public `FC4374B8`, kernel `FC4374B8` and `4351DD4E`, and permission `15894D0B` and `A1B88367`. [Public exports](https://pspdev.github.io/psplibdoc/modules/interruptman.prx_InterruptManager.html) · [Kernel exports](https://pspdev.github.io/psplibdoc/modules/interruptman.prx_InterruptManagerForKernel.html)

Built-in occurrence latches, resident driver permission data and the interrupt-priority change associated with the firmware permission call remain unmodeled. The occurrence query reports handler unavailable when it has no driver callback. Existing virtual enable and disable behavior is retained for primary handlers with no callback table.

## Verification

- The new Allegrex guest cases first failed because the driver registration path was restricted to the built-in lines. The first implementation run exposed overlapping guest fixture code and result memory. Moving the result records fixed all three backends. The full unit suite previously found an invalid-interrupt alias call reaching the manager before argument validation. Early validation restores the expected PSP error.
- The production build, 28 focused kernel interrupt cases, 1,369 unit cases and 12 serving checks passed. The serving check that binds an ephemeral port required loopback access outside the sandbox. Fourteen captured PSP cases passed on each of JavaScript dynarec, interpreter and Wasm, covering interrupts, VBlank, GE callbacks, timers, ERET and clock settings.
- A new MIPS ELF passed through the normal Node headless loader on all three engines. It verifies callback arguments, rejection before and after registration, activation, occurrence, release rollback and primary teardown. The preceding suspend and resume ELF also passes. A portable snapshot preserves the callback table, the permitted slot and the ownership link for primary teardown on all three engines.
- The pinned audit reports 457 pending pairs, 322 unregistered, 132 partial local behaviors and three local placeholders. Seven newly reviewed pairs account for the difference from the preceding checkpoint. The two verified older kernel aliases are excluded from the pending count.

## Execution metadata

- Date — 2026-12-29
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
