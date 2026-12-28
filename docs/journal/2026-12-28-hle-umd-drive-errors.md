# Report UMD drive errors through MediaMan

## Problem

The UMD error query always returned zero. PPSSPP and Jpcsp keep an error field with a healthy default. The firmware stores activation and deactivation results from the drive callbacks. Kernel callers can read or set the raw status. The user query translates seven current errno values to the older values for titles that lack a compiled SDK version. [MediaMan implementation](https://github.com/uofw/uofw/blob/master/src/kd/mediaman/mediaman.c) · [Firmware error definitions](https://github.com/uofw/uofw/blob/master/include/common/errors.h)

## Change

MediaMan now invokes registered guest drive callbacks with the power mode, common argument and GP. A valid activation or deactivation returns the usual result from its wrapper and records the backend status for a separate query. The virtual ISO backend reports no medium on activation after eject. A stale file read alone does not replace the MediaMan status. Original and 6.60 imports share the state, including raw error access, registration, unregistration and user-facing legacy mapping. [Kernel NID table](https://pspdev.github.io/psplibdoc/modules/mediaman.prx_sceUmd.html)

## Verification

- The guest test initially failed on the missing older error setter. It now verifies callbacks, GP preservation, all seven legacy codes, unchanged modern codes, error clearing, and unregistration in JavaScript JIT and interpreter. The tray fixture verifies that activating an ejected ISO records no medium and restoring the saved mounted disc restores the earlier status. Its error-query import is linked before the snapshot so the test runs the restored syscall stub.
- A MIPS ELF used the normal headless entry point. Its real kernel and user imports registered drive callbacks, checked their results and verified legacy translation in JavaScript JIT, interpreter and Wasm.
- Before the concurrent GPU rebase, the production build, all 1,164 unit tests and all 12 serving tests passed. Six captured PSP UMD cases passed in each of JavaScript JIT, interpreter and Wasm. They cover the API, callbacks, raw and filesystem reads, registration and drive waits.
- The published `1ece960a` revision repeated the same build, unit, serving, headless and six-case UMD results. Its full JavaScript JIT suite passed 810 of 811 cases. `threads/scheduling/scheduling` showed the previously observed vblank marker and thread ordering variation. The same published bundle passed the case in isolation. [Earlier scheduling run](2026-12-28-hle-latest-network-profile.md)

## Remaining checks

Guest callbacks use the emulator's synchronous kernel interop path. Transfer-level drive behavior and the internal filesystem assignment and event-flag exports remain separate MediaMan work. A physical fault capture is unavailable for the optical transport itself.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — gpt-6.2-sol
