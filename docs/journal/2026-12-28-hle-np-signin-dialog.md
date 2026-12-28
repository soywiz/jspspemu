# Handle the PSP NP sign-in utility lifecycle

## Problem

The guest could validate an NP sign-in request header. A valid request immediately returned `ERROR_UTILITY_IS_UNKNOWN`, status always returned `ERROR_UTILITY_WRONG_TYPE`, and the update and shutdown NIDs had no handlers.

## Change

Register all four sign-in functions with the shared utility dialog. Keep the 0x40-byte guest request, expose init, running, finished and shutdown through the guest clock, and release the utility slot after shutdown. Reserve a one-second interval for PSP button cancellation and respect the request's Circle and Cross preference. Shutdown writes the common result at 0x1c and the sign-in outcome at 0x30.

PPSSPP supplies the initialization and close delays, error constant and request layout. Jpcsp independently identifies the request size and canceled status. PPSSPP simulates a successful login and Jpcsp changes guest account flags. With the local service unavailable, the dialog reports `SCE_NP_AUTH_ERROR_SERVICE_DOWN` and failed sign-in without changing the account. The audit keeps the four NIDs partial because live authentication, firmware rendering, and the exact offline result and timing on a physical PSP are unverified. [PPSSPP dialog](https://github.com/hrydgard/ppsspp/blob/29f0a23d470b160606fe0c25f0f663baa3b8d226/Core/Dialog/PSPNpSigninDialog.cpp) · [PPSSPP error constants](https://github.com/hrydgard/ppsspp/blob/29f0a23d470b160606fe0c25f0f663baa3b8d226/Core/HLE/sceNp.h) · [Jpcsp request](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/HLE/kernel/types/SceUtilityNpSigninParams.java)

## Verification

- The new guest syscall regression verifies wrong type, bad pointers and sizes, exclusion with other dialogs, all status transitions, a held button, cancellation after release, and exact output words with unchanged guards. It passes in JavaScript JIT, the interpreter and Wasm. The full project build, 1,188 unit checks and 12 serving checks passed.
- A MIPS ELF that imports all four functions fails with the previous HLE module. It passes through the normal headless loader on all three CPU backends using a guest thread and guest delays.
- Four PSP capture cases passed on each backend, covering utility dialog sizes, status, abort and priority. The sizes fixture skips launching a valid NP sign-in request on the PSP. A separate portable state probe, saved with a pending offline outcome, resumed on all three CPU backends and wrote the result into restored guest RAM.
- The pinned audit reports 414 pending pairs, comprising 356 unregistered imports, seven placeholders and 51 partial implementations.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
