# Trace WipEout Pure's Ad Hoc race discovery

## Investigation

An earlier browser run displayed a WLAN switch error while opening WipEout Pure's multiplayer menus. In a fresh run of the European disc (`UCES00001`, version `1.01`), both guests passed the network initialization calls, registered an Ad Hoc control handler, connected to the empty group name, and opened PDP port 3658. The emulated WLAN switch stayed on. The empty nonblocking receive returned `0x80410709` (`ERROR_NET_ADHOC_WOULD_BLOCK`), consistent with the PSP socket capture. [PDP fixture](../../data/pspautotests-disabled/tests/net/adhoc/pdp.expected) · [PPSSPP PDP receive](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/sceNetAdhoc.cpp#L2588)

## Verification

- Two Chromium players using Wasm connected through a local discovery relay and exchanged PDP datagrams. Each saw the other in its Ad Hoc peer roster. One game reached the hosting lobby for a single race on Vineta K. The second stayed on the in-game search screen even after reopening it with the host already waiting. The advertised race and the race start remain unverified. This test exercised the retail Multiplayer menu. The downloadable single-player demo uses the independently verified [Game Sharing flow](2026-12-29-hle-game-sharing-upload-callback.md).
- The captured PSP `net/adhoc/pdp`, `net/adhoc/pair/basic`, and `net/adhoc/pair/joindata` cases passed under JavaScript dynarec, interpreter, and Wasm. Both consoles ran for each paired case. These captures cover PDP and pair setup. The browser test additionally reached bidirectional delivery through WebRTC.
- The pinned PPSSPP `29f0a23` and Jpcsp `00ac4d6` audit reproduced the checked-in inventory byte for byte. It retains 528 pending pairs across 102 libraries, with 290 explicit unimplemented registrations and 238 partial implementations. The trace did not expose a failed or missing syscall in the observed startup and PDP exchanges. Race discovery still needs evidence at the game datagram boundary before changing the HLE.

## Execution metadata

- Date — 2026-12-29
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
