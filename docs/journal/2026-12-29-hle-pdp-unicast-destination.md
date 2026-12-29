# Preserve the destination of queued PSP Ad Hoc datagrams

## Problem and change

WipEout Pure's guest sent a 20-byte PDP broadcast on port 3658 and its host queued a 248-byte unicast reply. The host supplied the correct destination to `sceNetAdhocPdpSend`. The returned stream held a view of guest RAM and WipEout reused the address buffer before the transmitter ran. All nine replies in the baseline trace reached the transport with a different destination, so the receiving game stayed on its search screen. The send path now snapshots the destination and payload before returning to the caller. [Initial WipEout trace](2026-12-29-hle-wipeout-adhoc-trace.md) · [PPSSPP PDP send](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/sceNetAdhoc.cpp#L2331) · [Jpcsp PDP send](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/HLE/modules/sceNetAdhoc.java#L800)

## Verification

- The first PPSSPP comparison stopped at host team selection. Confirming the team brought both guests into the Vineta K lobby on the local PPSSPP 2.0.2 build (`facf1f4`) and established a working reference for the same disc and menu route.
- The new MIPS regression initially sent two zeroed destinations after the guest overwrote its address buffer. JavaScript dynarec, interpreter, and Wasm now verify both distinct destinations, payloads, and socket ports at the scheduled transmit boundary.
- The production build, all 1,488 unit tests, and 14 local server tests passed. The captured PSP `pdp` case and paired `basic`, `joindata`, and `pdpleave` cases passed on all three CPU backends.
- Two Chromium players using Wasm, a local discovery relay, and a direct WebRTC connection discovered the same Vineta K race, entered the lobby, and started racing. All 24 sampled 248-byte replies used the correct remote destination. Accelerating the guest ship made it pass the host and move into first place on both displays. The test covered local discovery and the opening of the race.
- The audit against PPSSPP `29f0a23` and Jpcsp `00ac4d6` reproduced the inventory of 528 pending pairs across 102 libraries.

## Execution metadata

- Date — 2026-12-29
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
