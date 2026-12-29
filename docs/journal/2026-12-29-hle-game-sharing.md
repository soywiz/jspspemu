# Send Game Sharing executables over serverless Ad Hoc

## Problem

Local boot traces of Puyo Puyo!! 20th Anniversary and Puyo Puyo Fever 2 show all four Game Sharing imports. PPSSPP also records Sega Rally polling the status during play. Its dialog reports cancellation, and Jpcsp has no transfer in its update handler. PSPSDK describes a file or memory payload and single or multiple sending. [PPSSPP utility handlers](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/sceUtility.cpp#L1769) · [Jpcsp Game Sharing dialog](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/HLE/modules/sceUtility.java#L2093) · [PSPSDK Game Sharing parameters](https://pspdev.github.io/pspsdk/psputility__gamesharing_8h_source.html)

## Change

The four `sceUtilityGameSharing` imports now drive a transfer. The sending PSP program supplies the 0x64-byte PSPSDK request and reads the outcome after the receiver tries to launch the executable. Settings exposes **Game Sharing: Receive a game**. The receiving player enters the sender's invitation and confirms the offer before any executable is sent.

Game Sharing uses its own instance of the serverless Ad Hoc transport. The invitation selects a Nostr discovery topic. The game name, bytes and receipt travel over the peer-to-peer WebRTC data channel. The transfer acknowledges bounded chunks and can serve one or up to four recipients. The existing game Ad Hoc connection has its own port and lifetime. Canceling, closing the emulator or restoring a state closes the active sending session.

All four imports remain partial. Physical PSP wireless interoperability, legacy parameter blocks, upload callbacks and exact firmware timing remain unverified. The pinned inventory contains 515 pending library/NID pairs in 102 libraries, with 290 explicit unimplemented markers, 225 partial handlers and zero unregistered pairs.

## Verification

- The standalone sender failed on the previous build. Guest regressions now exercise the four real imports through JavaScript dynarec, interpreter and Wasm, covering activation guards, file and memory payloads, result words, cancellation and shutdown. An additional transport test checks four peers, chunk reassembly and a failed receiver launch.
- Chrome transferred a synthetic ELF between two split-worker players over real WebRTC with an isolated Nostr relay. The receiving ELF ran and the sending ELF verified both PSP result words. The Wasm run transferred a 70 KiB ELF, rejected an invalid invitation and kept the active game when the player canceled the prompt to close it. The initial browser test observed delivery with neither guest print captured. Switching the probes from terminal writes to the PSP test output device let the harness capture both entry points.
- The production build, 1,448 unit tests and 14 serving checks passed. The captured `utility/dialog/sizes`, `utility/dialog/status`, `utility/dialog/abort`, `utility/dialog/priority` and paired Ad Hoc `basic` case passed on dynarec, interpreter and Wasm. Both ordinary Ad Hoc peers also matched their PSP captures in Chrome over the existing serverless transport. A retail game transfer and the public relay path remain unverified.

## Execution metadata

- Date — 2026-12-29
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
