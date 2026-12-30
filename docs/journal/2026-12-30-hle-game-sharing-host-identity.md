# Supply the host station address to modern Game Sharing launches

## Problem and change

After Game Sharing, the Puyo Puyo!! 20th Anniversary receiver joined `PUYO20TH` and received 12-byte matching announcements. Its `HELLO` callbacks returned normally, but the game kept the room list empty and eventually reported a communication error. The received executable started with the guest path as its only argument. The same launch with the real host station address and the short offer name called `sceNetAdhocctlGetNameByAddr` and showed the host in the room list.

The host now provides its PSP station MAC for every supported request size. Game Sharing sends the same optional message as the legacy 84-byte request path and the loader uses the existing USB/WLAN argument layout. The transfer endpoint still has its own address. A delivery from an older sender that omits the optional message still boots with the guest path. [Previous launch argument work](2026-12-29-hle-game-sharing-legacy-launch-arguments.md) · [PSPSDK matching callbacks](https://pspdev.github.io/pspsdk/pspnet__adhocmatching_8h.html) · [PPSSPP matching callback dispatch](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/sceNetAdhocMatching.cpp#L81)

## Verification

- The baseline WebRTC peers exchanged matching announcements and the guest ran the callbacks. The callback and loaded module both had a zero global pointer. Moving the callback data to user memory in a diagnostic build left the same empty lobby. The launch argument change was the first replay that made the host selectable.
- The 100-byte guest-import regression initially failed on all three engines because the receiver got no host name or address. With the fix, memory and file transfers both carry the sender's station MAC and short name. The existing 84-byte upload and USB/WLAN boot coverage passed.
- Two Chromium Wasm and WebGPU players using the Japanese Puyo Puyo!! 20th Anniversary release discovered the host without an invitation code and transferred the 4,421,116-byte PBP over WebRTC. The receiver selected the room, both players picked characters, and the original-rules battle started. Left and down input from the receiving player placed the same pair in the leftmost column and produced the same score on both displays. Both displays awarded the guest the same round win.
- The European Bomberman release again transferred its 7,937,696-byte PBP. After the receiver opened the shared battle menu and joined the host, both players entered the Standard arena and captured an identical battle frame after guest input.
- The build, 1,545 unit tests, 14 local server tests and five captured PSP cases on each of JavaScript dynarec, interpreter and Wasm passed. Physical PSP interoperability remains unverified. The pinned inventory retains 542 pending library/NID pairs.
- The first push encountered the Wasm change `d9b81608` on `main`. After rebasing, the build, 1,546 unit tests, 14 local server tests and all five PSP cases on each engine passed. The Game Sharing implementation, fixtures and pending inventory matched the browser-tested revision.

## Receiver comparison

The same game, render scale, Wasm backend and two-player sharing route are shown shortly after boot, before selecting a room.

![Receiver searching with an empty room list](images/2026-12-30-hle-game-sharing-host-identity/before.png)

![Receiver with the host's two-player room selected](images/2026-12-30-hle-game-sharing-host-identity/after.png)

## Execution metadata

- Date is 2026-12-30.
- Provider is OpenAI.
- Exact model is Unavailable (not exposed by runtime).
