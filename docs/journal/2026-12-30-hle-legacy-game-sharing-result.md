# Report completed transfers in the legacy Game Sharing result

## Problem and change

Burnout Legends loaded the shared demo but kept polling `sceUtilityGameSharingGetStatus` after the utility had returned to status 0. Its guest code reads the result at offset `0x4c` of the `0x54`-byte callback request and advances to multiplayer on `1`. It takes the cancellation branch on `2`. JSPspEmu wrote common utility success `0` into both result fields.

The legacy request now reports `1` at `0x4c` once the receiver confirms that it loaded the program. The common utility result at `0x1c` reports `0` on success. Cancellation reports `2` and failure reports the error code. The newer `0x64`-byte request reports `0` in both fields on success.

## Verification

- The guest regression failed on JavaScript dynarec, interpreter and Wasm before the correction. All three now check the distinct successful result words, the unchanged error result, the callback's complete upload and the request boundary. The newer file and memory requests still pass on all three engines. All 25 focused tests, 1,508 unit tests, 14 server tests and the build passed.
- The PSP captures for dialog sizes, dialog status and paired adhoc discovery passed on all three engines. The adjacent adhoc captures for access-point initialization, discovery, scan state and peer-to-peer matching also passed on each engine.
- In Chromium with Wasm, European Burnout Legends shared the same 5,091,376-byte demo on both builds. With the corrected field, the host stopped polling the finished utility and entered its multiplayer menu. The shared demo and host joined the same MAC-derived adhoc group, exchanged PTP data and entered the same Silver Lake race with two drivers. [Burnout Legends manual](https://manuals.plus/m/1c3f6b55579a5773031230642a80b1e2a8af733fed2280235209222a0fba2538.pdf#page=15)
- European Fired Up shared and booted its own 7,451,232-byte demo. The host closed the follow-up offer, returned through Extras and created a multiplayer lobby in the same session. The shared demo joined, downloaded Arctic and entered the live Deathmatch alongside the full game.
- The audit matched the checked-in inventory with 531 pending pairs across 102 libraries. Game Sharing Update remains partial pending physical PSP interoperability and coverage of other legacy games.

Both captures show the Burnout Legends host after the receiver loaded the same demo. The game's own multiplayer prompt appears after it reads the corrected result.

![Burnout Legends host still on the Game Sharing screen after the receiver loaded the demo](images/2026-12-30-hle-legacy-game-sharing-result/before.png)

![Burnout Legends host waiting in its own multiplayer session after sharing the demo](images/2026-12-30-hle-legacy-game-sharing-result/after.png)

## Execution metadata

- Date `2026-12-30`
- Provider `OpenAI`
- Exact model `Unavailable (not exposed by runtime)`
