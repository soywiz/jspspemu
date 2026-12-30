# Report successful transfer in the modern Game Sharing request

## Problem and change

Puyo Puyo!! 20th Anniversary uses a `0x64`-byte Game Sharing request to send its 4,421,116-byte PBP. After `sceUtilityGameSharingGetStatus` returned to zero, the sender read the transfer result at offset `0x4c` and waited for it to leave zero. The emulator wrote `1` for completion in the older callback layout and wrote `0` in the modern layout. The transfer result now uses `1` for a completed transfer in both layouts. The common dialog result still uses `0` for success and the existing error or cancellation value when the operation fails.

The host branch was confirmed in the retail executable and in the two-player run. PPSSPP's Game Sharing handler returns cancellation. Jpcsp's Game Sharing dialog lacks a working transfer. The earlier Burnout Legends test supplied the corresponding completion value for the callback layout. [PPSSPP 29f0a23](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/sceUtility.cpp#L1769) · [Jpcsp 00ac4d6](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/HLE/modules/sceUtility.java#L2093) · [Callback layout verification](2026-12-30-hle-legacy-game-sharing-result.md)

## Verification

- The guest regression failed at offset `0x4c` on JavaScript JIT, interpreter and Wasm. Both the memory and file forms of the modern syscall request now pass. The tests also exercise refusal, missing payload, cancellation and the callback layout.
- In Chrome on Wasm and WebGPU, the same retail Puyo Puyo menu and two-player sharing option reproduced the stalled host after a successful transfer. On the fixed build the host opened its lobby and created `PUYO20TH` using the game's own Ad Hoc product. The receiver still searched under the initial `GameShar` transfer room and failed to find that lobby. The quick-save replay had no saved slot, so both menu paths were replayed with the same render scale and CPU engine.
- European Bomberman discovered the host without an invitation code, transferred its 7,937,696-byte PBP, and connected the two players to `hbomSH`. They started a Standard battle. Movement entered on the receiving player appeared on both screens.
- After updating to `b95687a3`, the production build, 1,543 unit tests and 14 server tests passed. The dialog status and abort captures and the Ad Hoc basic, scan-info and list-size pairs passed on all three engines. The initial capture command used aggregate names for two pairs and reached an `ENOENT` for the individual PRX. Selecting the `_host` entry runs the corresponding host and client captures.
- The reference audit retains 542 pending pairs, including the remaining Game Sharing handoff and physical PSP interoperability.

![The Puyo Puyo host remains black after the completed transfer](images/2026-12-30-hle-modern-game-sharing-result/before.png)

![The Puyo Puyo host enters the two-player lobby after the same transfer](images/2026-12-30-hle-modern-game-sharing-result/after.png)

## Execution metadata

- Date is 2026-12-30.
- Provider is OpenAI.
- Exact model is Unavailable (not exposed by runtime).
