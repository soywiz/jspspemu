# Handle legacy PSP USB module load and unload calls

## Problem

Maplus Portable Navi reached its title screen and called `sceUtilityLoadUsbModule` with legacy USB module ID 2. JSPspEmu reported the import as unimplemented. The disc also imports `sceUtilityUnloadUsbModule`.

## Change

Register both entry points and track the five legacy USB module IDs through load, duplicate load, unload, and reload. The legacy loader keeps its own IDs, which include the accessory module used by Maplus at startup. The existing utility wait mechanism accounts for the load in guest time.

[PPSSPP](https://github.com/hrydgard/ppsspp/blob/ad1b50cf6af7881dfd97d56212a1c3df37534ad7/Core/HLE/sceUtility.cpp) documents the five IDs. [Jpcsp](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/HLE/modules/sceUtility.java) uses the `0x801108xx` error family for its legacy loader's duplicate and missing entries.

## Verification

- The new regression first failed to resolve the legacy imports. Both NIDs resolved after the change, and the test passed for valid, invalid, duplicate, and unloaded IDs.
- All 702 unit cases and 12 isolated-server cases passed. The browser build succeeded.
- In Chrome at 4×, Maplus passed the USB module-loading call and then reached a separate missing import, `sceKernelRegisterSysEventHandler` (`0xCD9E4BB5`). The disc remains in `@untested` until map interaction can be verified.

## Execution metadata

- Date 2026-12-27
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
