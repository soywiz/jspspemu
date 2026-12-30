# Report the common network pool through the interface library

## Problem

The original European Ridge Racer disc contains a version 1.01 `sceNet_Library`. Its public `sceNetGetMallocStat` wrapper passes the output pointer directly to `sceNetIfhandle_lib/0x4C2886CB` and returns the result. JSPspEmu reported an unresolved import and left the three output words untouched. Jpcsp lists the NID as unimplemented in its combined interface class. [Pinned Jpcsp interface module](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/HLE/modules/sceNetIfhandle.java#L396)

## Change

Both interface library exports now use the same common network pool query as the public `sceNet` API. A valid buffer receives the three-word record and a null pointer returns the documented invalid-argument error. The pool capacity reflects the actual reservation. Per-allocation accounting for peak usage and free space remains open for all three entry points. The pinned inventory records both firmware library names as partial. It contains 551 pending pairs, 254 explicit placeholders, and 297 partial functions, with no pending pair lacking a registration. [PSP networking API](https://www.ppsspp.org/docs/development/adhoc/api/scenet/#scenetgetmallocstat)

## Investigation notes

The Ridge Racer and Tales of Phantasia disc modules were also checked as potential references for missing video calls. Both contain the original `sceVideocodecScanHeader` wrapper. The Tales of Phantasia version confirms the decoder type check and the input pointer and byte count at offsets `0x24` and `0x28`. It dispatches the scan to the Media Engine, so the wrapper establishes the input contract without showing which output fields the engine writes. The independent PSP-native implementation leaves that Media Engine result unmodeled. The video entries remain pending. [PSP-native video boundary](https://github.com/fabegalo/psp-native/blob/699ecf76e0a7135b78630afb089a663c5a615522/src/psp_media.cpp#L391)

## Verification

- The guest regression failed with a missing export on all three engines before the change. All 16 focused network utility tests passed afterward. They cover both library names, the null-pointer error, the complete three-word record, the following untouched word, and the empty record after termination.
- Loaded the original Ridge Racer module from the disc with the emulator's module loader. A diagnostic guest thread initialized the pool through the retail executable's own import, called the original wrapper, and terminated through the retail executable's import. The unchanged wrapper went from `0x8002013A` to success with capacity `0x1ffe0` on JavaScript JIT, interpreter and Wasm. This harness tested the guest call path directly. It did not enter a multiplayer race.
- The production build, all 1,586 unit tests, and all 14 local server tests passed. The PSP captures `net/inet/offline`, `net/adhoc/apctlinit`, `net/adhoc/socketids`, and `net/primary/ether` passed on each of the three engines.

## Execution metadata

- Date `2026-12-30`
- Provider `OpenAI`
- Model `Unavailable (not exposed by runtime)`
