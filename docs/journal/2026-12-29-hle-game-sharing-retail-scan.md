# Trace the Ad Hoc scan seen by the shared Puyo Puyo executable

## Problem

The transferred executable from Puyo Puyo!! 20th Anniversary stayed in its room search after ebc43234. The previous trace showed an advertisement at the transport, with no evidence of what the guest received through `sceNetAdhocctlGetScanInfo`.

## Findings

In two split-worker Chrome players using a local Nostr relay and real WebRTC, the receiving PSP program successfully initialized Ad Hoc and completed its scan. `sceNetAdhocctlGetScanInfo` returned 28 bytes in the size query. The follow-up call wrote one ordinary room with group `GameShar`, channel 1 and mode 0, and returned success. The title kept issuing scan and scan-info requests. It made no Join or Connect request during the observed search period.

The sender initialized Ad Hoc Matching before opening the Game Sharing dialog. It received utility result 0, called Shutdown and saw the dialog return to status 0. No subsequent Ad Hoc import was observed. A second transfer traced the sender through shutdown. The guest continued processing display, controller, audio and semaphore calls. It called `sceUtilitySavedataGetStatus` while the sharing dialog was shutting down. That call by itself does not establish why the title stops opening rooms. The room carried in the invitation is the sender's pre-transfer room.

The captured 28-byte record agrees with the pinned references. PPSSPP clears whole records in the provided span and Jpcsp uses the same scan layout. Jpcsp leaves the Game Sharing transfer dialog unimplemented and PPSSPP reports cancellation. Neither utility implementation supplies a working multiplayer handoff to mirror. [PPSSPP scan export](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/sceNetAdhoc.cpp#L3011) · [Jpcsp scan export](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/HLE/modules/sceNetAdhocctl.java#L1188) · [PSPSDK Game Sharing request](https://pspdev.github.io/pspsdk/psputility__gamesharing_8h_source.html)

## Verification

- The normal PSP captures `net/adhoc/pair/scaninfo`, `net/adhoc/pair/listsizes` and `net/adhoc/scanstate` passed on dynarec, interpreter and Wasm. The browser trace confirmed that the guest import wrote the advertised room record.
- The title reached its room search after the complete 4,421,116-byte PBP transfer. A playable multiplayer match remains unverified.

## Execution metadata

- Date — 2026-12-29
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
