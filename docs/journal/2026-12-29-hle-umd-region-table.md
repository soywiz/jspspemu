# Report the virtual console's UMD regions

## Problem

The firmware's region query and the VSH wrapper did not resolve. PPSSPP and Jpcsp accept every request through their region handlers. The uOFW implementation loads five IdStorage leaves with backup keys and matches the combined media and region code against the table's entries. The VSH uses the same query when evaluating a disc. [uOFW region query](https://github.com/uofw/uofw/blob/b3d2d9448723a95bbb918cd51742f69a01a3af60/src/kd/chkreg/chkreg.c#L232) · [VSH export catalog](https://pspdev.github.io/psplibdoc/modules/vshbridge.prx_sceVshBridge.html) · [Firmware call trace](https://github.com/fabegalo/psp-native/blob/main/docs/architecture.md)

## Change

The existing European retail identity now carries a read-only UMD region table. It accepts the European game and video codes and the worldwide game code. The firmware driver and VSH wrapper use these entries, and IdStorage exposes the same pairs and terminator through keys `0x0102`–`0x0106` and their backups. The Jpcsp Java class name stays recorded as a library mismatch. [Region constants](https://github.com/uofw/uofw/blob/b3d2d9448723a95bbb918cd51742f69a01a3af60/include/chkreg.h#L39) · [PSP-1004 manual](https://cdn.migros.ch/mservice-documents/b759758ab9a6fc588bbd8b0f27a5547db26f752e/bedienungsanleitung.pdf#page=137)

The region table represents the emulator's profile. Complete regional variants, hardware tables for additional media types and physical UMD validation remain open. The virtual leaves contain region records and no authenticated certificate data. The separate product-code import still requires the firmware's authenticated console certificate. [Product code routine](https://gist.github.com/joel16/97925b58cd37cb0d0b3e789a6145066b#file-sceopenpsidgetproductcode-c-L156)

## Verification

- The previous revision fails the guest test with the missing IdStorage leaf. The updated test verifies both library entry points, accepted and denied combinations, the primary and backup records, adjacent output bytes, and the absence of the certificate leaves.
- The standalone kernel ELF passes through the normal Node CLI in dynarec, interpreter, and Wasm. It checks both region exports and reads the virtual table through the IdStorage import.
- The production build, all 1,429 unit tests and 14 serving checks passed. The captured UMD API, callback, filesystem and raw access tests and the kernel partition test passed on all three engines. The pinned audit reports 501 pending pairs in 102 libraries, with 294 unimplemented, 207 partial and zero unregistered.

## Execution metadata

- Date — 2026-12-29
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
