# Keep PSP Game Sharing available during long waits and transfers

## Problem and change

The host closed its offer 90 seconds after the guest opened Game Sharing, even when it was still waiting for a player. The receiver used a second fixed deadline for the complete download and boot. A slow connection could fail while both progress bars were still advancing.

Keep the host's offer active while it waits for someone to accept or for the user to cancel. Once the host approves a request, allow 90 seconds of inactivity and renew that interval on transfer acknowledgements. The receiver renews its interval when it receives the offer or a valid chunk. This is a timeout for the emulator transport. Physical PSP timeout values remain unmeasured. The pinned references expose the Game Sharing dialog without an equivalent working transfer. [PPSSPP 29f0a23](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/sceUtility.cpp#L1769) · [Jpcsp 00ac4d6](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/HLE/modules/sceUtility.java#L2093)

## Verification

- The delayed-discovery regression failed on the previous sender when the clock passed 90 seconds. It now discovers that sender and completes a separate download whose chunk intervals add up to more than 90 seconds. A dropped acknowledgement still expires the transfer without starting the incomplete program.
- The European Bomberman disc remained discoverable after more than 90 seconds in the normal Chromium player with Wasm. A second player found it from Settings without a code, and both windows displayed progress during the 7,937,696-byte PBP copy. The guest booted the shared executable through the regular player loader and joined the two-player battle lobby. The browser test used a local Nostr relay and WebRTC.
- The production build passed. The focused run passed 24 cases, including real guest utility imports in JavaScript dynarec, interpreter, and Wasm. The full unit suite passed 1,503 cases and the local server suite passed 14. Five captured PSP cases passed on each backend, covering utility dialog sizes and status, module loading, and paired Ad Hoc basic and join data.
- The pinned audit reports 530 pending module/NID pairs across 102 libraries. The ledger records the new evidence for Game Sharing Update as a partial implementation. The historical Git bundle still verifies against the original base and contains the recovery checkpoint.

## Execution metadata

- Date — 2026-12-29 UTC
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
