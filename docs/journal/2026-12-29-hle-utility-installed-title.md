# Launch an installed title through sceUtility

## Problem

All four `sceUtilityInstall` imports were registered as unimplemented. PPSSPP `29f0a23` leaves this path inert. Jpcsp `00ac4d6` describes a 0x64-byte request with the game directory name at 0x34 and a 16-byte key at 0x54. Its update attempts to load `ms0:/PSP/GAME/<name>/EBOOT.PBP`, and its source leaves the firmware transition open. [PPSSPP implementation](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/sceUtility.cpp) · [Jpcsp request layout](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/HLE/kernel/types/SceUtilityInstallParams.java) · [Jpcsp dialog implementation](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/HLE/modules/sceUtility.java)

## Change

The utility reserves the shared dialog slot, reads the installed file from the guest Memory Stick, and uses the existing LoadExec path to start an unencrypted user-mode executable with the Memory Stick game boot type. The loader checks the PBP, ELF relocations, entry point and stack space in separate guest memory before it replaces the caller. A missing or malformed title and a request that needs a key complete with a failure result, after which the caller can shut down the dialog and retry. A successful launch uses the installed game's own title and disc ID.

All four imports remain partial. The exact PSP request validation, transition timing, runtime replacement and keyed title handling remain unverified. The pinned inventory has 465 pending pairs in 101 libraries, with 297 explicitly unimplemented, 168 partial and zero unregistered candidates.

## Verification

- The new guest regression initially received the unlinked import error on each engine. A first pass used a direct MemoryVfs mount with the wrong root path. The stable fixture now writes to the emulator's Memory Stick and uses a user-mode PSP capture as the installed title.
- The first detached ELF check registered real HLE providers. That attempted to initialize the network module before the detached context had a network manager. The final check resolves the import records in temporary memory, and real module bindings are set by the normal loader when starting the title.
- Booting the launcher and installed title with distinct PARAM.SFO disc IDs exposed that the shared LoadExec path kept the launcher's ID. Clearing the boot identity for the installed-title transition gives the target its own game ID and state namespace.
- Guest regressions verify the request layout, competing calls, a missing title, an ELF whose entry point is unaligned, a keyed request, the failure result and shutdown, and startup from a valid PBP. A standalone Allegrex ELF also writes the PBP through the PSP file imports and launches it through the normal Node CLI. The installed title emits the exact `net/parseuri/escape` PSP capture on JavaScript dynarec, interpreter, and Wasm.
- The captured `modules/loadexec/loader` and `net/parseuri/escape` passed independently on all three engines.
- After rebasing onto `8684c388`, the build and all 1,418 emulator tests passed. The sandboxed serving run could not bind a local port. The final run with loopback access passed all 12 serving tests. The audit comparison kept the same set of pending pairs and changed only the four Install classifications.

## Execution metadata

- Date — 2026-12-29
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
