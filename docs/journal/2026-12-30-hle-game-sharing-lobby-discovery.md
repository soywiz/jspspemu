# Scan the game product after Game Sharing

## Problem and change

Puyo Puyo!! 20th Anniversary creates its `PUYO20TH` lobby under retail product `NPJH50492` after the Game Sharing transfer. The received executable registers the same product. Its Ad Hoc scans were restricted to the original `GameShar` room under the transfer product, so the guest never called `sceNetAdhocctlJoin` for the gameplay lobby.

The scan now includes the product registered by the receiving game alongside the original room. The original room still matches its group, channel and BSSID. A join uses the product for the actual BSSID chosen by the game. Worker and page side ports keep both simultaneous subscriptions alive and clean up each independently. The 28-byte PSP scan record and the existing completion timing are preserved. [PPSSPP 29f0a23 scan](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/sceNetAdhoc.cpp#L2953) · [Jpcsp 00ac4d6 scan record](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/HLE/modules/sceNetAdhocctl.java#L1188)

## Verification

- The baseline tests could neither discover the later lobby nor keep the two scan subscriptions active on the same worker port. The updated tests cover discovering and joining the lobby, ignoring an unrelated transfer room, leaving the other port session active when one closes, and cleaning up both scan subscriptions.
- In split-worker Chrome on Wasm and WebGPU, Puyo Puyo transferred its 4,421,116-byte PBP without an invitation code. The receiver passed the actual `PUYO20TH` scan record to `sceNetAdhocctlJoin`. Both players had the same lobby BSSID and reported one WebRTC peer. The received game's matching screen remained empty and later reported a communication error. A complete Puyo Puyo match remains unverified.
- The first instrumented replay failed while its temporary trace read a word outside guest RAM and formatted it as a string. A fresh replay with that diagnostic corrected reproduced the join and WebRTC peer membership without the trace error.
- European Bomberman again discovered the host, transferred its 7,937,696-byte PBP and joined `hbomSH`. Both players entered a Standard battle, and movement from the receiving player appeared on both screens. Both browser tests used a local signaling relay with WebRTC data channels.
- The build, 1,545 unit tests and 14 local server tests passed. Utility dialog status and the basic, discovery, Game Mode scan, scan-info and list-size Ad Hoc pairs matched the PSP captures on JIT, interpreter and Wasm. The pinned inventory retains 542 pending pairs, including the remaining Game Sharing compatibility work.
- The first push encountered the concurrent WebGPU update `15c14457` on `main`. After rebasing onto that commit, the build, both test suites, all six PSP captures on each backend and the pending inventory check passed again.

## Execution metadata

- Date is 2026-12-30.
- Provider is OpenAI.
- Exact model is Unavailable (not exposed by runtime).
