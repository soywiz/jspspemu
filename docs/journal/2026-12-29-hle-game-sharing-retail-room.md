# Carry the sender’s Ad Hoc room into a received game

## Problem

Puyo Puyo!! 20th Anniversary shares a 4,421,116-byte PBP through the 100-byte utility request. The receiving browser booted the executable through the regular player loader and entered the game's room search. The host received success, shut down the sharing utility and had already announced `GameShar`. Tracing the normal Ad Hoc imports showed that the sender used product `000000001` with type 2 and the receiver used `NPJH50492` with type 0. The browser directory placed the two products in separate namespaces. [Official game specifications](https://puyo.sega.jp/puyopuyo%21%21/spec/index.html)

## Change

After the receiver accepts the offer, the sender can include the product namespace, group, channel and BSSID of its existing Ad Hoc room. The receiver carries this optional information into the runtime. Ad Hoc scans use the sender's namespace and show only the selected room. Connect by name uses its BSSID when the guest has no scan result. An explicit Create still creates a room. The title still supplies its own PSP product bytes, and the executable boots through the regular player loader. Receivers also accept a transfer from a build that sends only the executable.

## Verification

- The regression covers room metadata for four receiving peers, namespace selection, exclusion of a different BSSID or game-mode lobby, a direct join and an explicit room creation. The existing guest probes cover the transfer imports on dynarec, interpreter and Wasm.
- With a local Nostr relay and real WebRTC, the receiving browser booted the PBP, carried the exact room into the worker and saw the sender's matching BSSID in Ad Hoc scans. The title kept displaying its search screen without requesting a join. The sender returned success from the transfer and displayed a black screen afterward. A retail multiplayer match remains unverified.
- The build and PSP captures for utility dialog sizes, dialog status and the basic paired Ad Hoc case passed. The captures use all three CPU backends.
- The audit of the pinned PPSSPP and Jpcsp revisions still reports 515 pending entries, with 290 explicit unimplemented markers and 225 partial handlers. Physical PSP wireless interoperability and upload callbacks remain unverified.

## Execution metadata

- Date — 2026-12-29
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
