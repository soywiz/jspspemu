# Advertise the title of the shared PSP program

## Problem and change

Fired Up offers its own multiplayer demo and two other titles from the Extras menu. Before this change, the WipEout Pure offer appeared as “Fired Up” on the receiving console. `sceUtilityGameSharingUpdate` advertised the application running on the host. It now reads the shared PBP's `PARAM.SFO` title through the existing game metadata reader. A program without a readable title uses the existing host or short offer name. The eight-byte name still travels separately for the PSP launch arguments. [PSP Game Sharing manual](https://manuals.playstation.net/document/en/psp/current/game/game.html) · [PSPSDK request structure](https://pspdev.github.io/pspsdk/psputility__gamesharing_8h_source.html)

## Verification

Both captures show the receiver in the same Spanish launcher settings on Chromium with Wasm. The sender chose WipEout Pure from the European Fired Up disc on both builds.

![WipEout Pure incorrectly identified as Fired Up](images/2026-12-29-hle-game-sharing-payload-title/before.png)

![The same offer identified as Wipeout Pure](images/2026-12-29-hle-game-sharing-payload-title/after.png)

- Both launches used the same 8,375,792-byte WipEout Pure PBP, assembled by 118 legacy upload callbacks including the terminator. The SHA-256 of the offered bytes matched between builds. The guest found the corrected title without a code and booted WipEout Pure with the sender's station MAC and `GameShar` launch argument. Both windows displayed progress during the copy over WebRTC with a local Nostr relay.
- Fired Up also sent its own 7,451,232-byte multiplayer demo in the baseline run. The downloaded program reached its multiplayer menu. The host of the WipEout share reached Game Sharing status zero and completed `sceNetAdhocMatchingTerm`. It continued to poll `sceNetAdhocctlGetState`, which reported Connected in `GameShar`. A full Fired Up multiplayer match and the host's return from that state remain unverified.
- On the previous build, the guest import tests timed out while waiting for the PBP title on each of the three engines. All 24 focused tests now pass. They check that file sharing advertises the PBP title, a raw ELF retains the fallback, and the delivered bytes and short name match the request. The build, 1,507 unit tests, 14 server checks, and four captured PSP cases on each of JavaScript dynarec, interpreter, and Wasm passed. The pinned inventory remains at 531 pending pairs across 102 libraries.

## Execution metadata

- Date — 2026-12-29 UTC
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
