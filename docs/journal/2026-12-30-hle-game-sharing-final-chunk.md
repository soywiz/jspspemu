# Report the last Game Sharing chunk before guest boot

## Problem and change

The host's Game Sharing bar reported 99% while the receiver showed 100% and loaded the game. The receiver acknowledged each intermediate chunk and waited for the game to boot before sending the final receipt. The receiver now acknowledges the last chunk through the same message used for the other chunks. The host refreshes the transfer deadline and reports all received bytes once. The existing final receipt still determines whether the guest boot succeeded. Older hosts ignore an acknowledgement after the last chunk, and older receivers report completion through their final receipt.

## Verification

- The regression test reproduces the missing last byte while the receiving loader is pending. With the fix, the sender reports the complete byte count before the loader is released. A subsequent boot failure still fails the share, with no second progress update.
- Shared the same 7,937,696-byte European Bomberman demo in two Chromium pages on each build. Both runs used Wasm, WebGPU, a local Nostr relay and WebRTC. Held the guest worker request until both bars were recorded. The guest showed 100% in both runs. The host changed from 99% to 100%. Releasing the worker request let the shared game boot in both runs. With the fix, the guest joined the host's Game Sharing group and both entered the same Standard battle.
- Build passed. All 1,508 unit tests and 14 server tests passed. The focused Game Sharing and shared-program boot suite passed all 25 tests. The PSP captures for utility dialog sizes, dialog status, LoadExec and paired adhoc discovery passed on dynarec, interpreter and Wasm.
- The pinned audit reports 531 pending pairs across 102 libraries. It records 290 explicitly unimplemented entries and 241 with partial behavior. Physical PSP interoperability remains unverified.

Both captures show the host in the same Spanish dialog while the receiver's worker request was held.

![Bomberman host showing 99% after the guest received every byte](images/2026-12-30-hle-game-sharing-final-chunk/before.png)

![Bomberman host showing 100% while the guest is still loading](images/2026-12-30-hle-game-sharing-final-chunk/after.png)

## Execution metadata

- Date `2026-12-30`
- Provider `OpenAI`
- Exact model `Unavailable (not exposed by runtime)`
