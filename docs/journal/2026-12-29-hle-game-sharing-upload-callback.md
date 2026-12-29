# Stream legacy Game Sharing uploads from the guest

## Problem and evidence

WipEout Pure submits a 0x54-byte request with the callback argument at 0x44 and the callback address at 0x48. The existing handler rejected this layout. A diagnostic call returned 72,200 bytes beginning with a PBP header that described an 8,375,792-byte container. Sending only that first block failed to boot. A repeated-callback trace returned 116 blocks of 72,200 bytes, a final 592-byte block, and then a zero-length success. The callback reused the same guest buffer. [Request discovery](2026-12-29-hle-game-sharing-legacy-request.md) · [Jpcsp callback ABI](https://www.javatips.net/api/jpcsp-master/src/jpcsp/HLE/kernel/types/SceUtilityGameSharingParams.java)

## Change

The legacy update calls the guest upload routine with its argument and two output words on the caller's stack. The routine can wait on guest file I/O. The HLE copies each block before returning control to the game, limits the accumulated payload to the existing Game Sharing bound, and hands the complete program to the existing discovery, approval, progress and receipt flow. The wait and accumulated bytes survive guest snapshots. A callback error, invalid extent, or empty upload finishes with an error.

## Verification

- The guest regression originally failed with `0x80110003` at initialization. It now runs real MIPS callbacks on JavaScript dynarec, interpreter, and Wasm, reuses the upload buffer, restores a snapshot between chunks, verifies exact bytes at the recipient, and rejects an invalid returned address.
- The production build, all 1,482 unit tests, and 14 local server tests passed. Four captured PSP utility cases and the paired Ad Hoc basic case passed on all three CPU backends. The first pair selection used the display name. Selecting the host fixture started both consoles.
- Two Chromium players using Wasm discovered the European WipEout Pure share without a code, requested it, and transferred the 8,375,792-byte demo through the local serverless transport. Its SHA-256 matched `SHARE.BIN` from the local disc, and the receiving player booted through the normal loader and started a single race. The transfer remained local.
- The PSP dialog-size capture skips execution of all three supported firmware request sizes. The inventory retains 528 reviewed pending pairs, with 290 explicit unimplemented registrations, 238 partial implementations and zero missing registrations. Physical PSP interoperability, the 0x50-byte layout, and callback forms of the 0x64-byte request remain unverified.

## Execution metadata

- Date — 2026-12-29
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
