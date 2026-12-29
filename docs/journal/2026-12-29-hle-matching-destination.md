# Retain the peer address for asynchronous Ad Hoc Matching sends

## Problem and change

`sceNetAdhocMatchingSendData` copied the message payload into its radio queue and kept a view of the guest's MAC buffer for the scheduled transmission and timeout. A guest that reused the buffer could send to a different address and receive a timeout that identified a different peer. The queue now owns the six-byte destination through send and timeout. PPSSPP queues the send using its stored peer address, and Jpcsp reads the caller's address into its MAC structure before dispatch. [PPSSPP matching send](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/sceNetAdhocMatching.cpp#L2359) · [Jpcsp matching send](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/HLE/modules/sceNetAdhocMatching.java#L333)

## Verification

- The new MIPS regression establishes a matching session through the guest imports, queues a data message, overwrites the two input buffers, and lets the radio transmit. It first observed a zero destination. The fixed path delivers the selected peer's address and all four original data bytes on JavaScript dynarec, interpreter, and Wasm.
- The production build, all 1,493 unit tests, and 14 local server tests passed. Captured PSP pairs `matching`, `matchingorder`, and `matchingp2p` passed on all three CPU backends.
- Two Chromium players using Wasm repeated the European Bomberman transfer through the local discovery relay, joined the shared lobby, and started a standard battle together. The reference audit retains 528 pending pairs across 102 libraries.

## Execution metadata

- Date — 2026-12-29
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
