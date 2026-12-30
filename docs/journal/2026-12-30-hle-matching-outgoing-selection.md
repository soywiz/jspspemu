# Reserve and retry outgoing Ad Hoc Matching selections

## Problem

SelectTarget sent a join request or accept message even when the guest matching pool could hold neither the options nor a packet. Reporting success when the message was sent also prevented games from observing the PSP's distinction between an exhausted option allocation and a temporary shortage of packet space.

## Change

SelectTarget copies nonempty options to the guest pool and retains them until the peer replies or the game cancels or stops the request. If the options cannot fit, it returns `0x80410809` before changing the handshake state. The serialized packet requires a second reservation of four bytes plus the options, including the header for an empty selection. If packet space is exhausted, the accepted selection retries at the context's message interval. The queued selection owns its destination and option bytes so the game can reuse the original buffers.

## Verification

- Two copies of the original Ridge Racer PRX used guest PDP syscalls to connect. For all three CPU backends, the original and HLE agreed on the SelectTarget return value, live allocation and peak for five option sizes on both sides. A separate probe held free space at 0, 16 and 24 bytes on each side. Both implementations withheld the outgoing packet while space was exhausted and delivered the selection after space became available, including an empty selection. The original also recovered after more than two seconds of exhaustion. The pair probes agreed on the callback bytes and on the live pool after cancel, reselection and Stop.
- The new guest regression failed on the previous build at the missing out-of-memory result. It covers repeated allocation failure, retry with both input buffers overwritten, cleanup on reply and cancellation, and suppression of the retry after Stop. The existing peer regression accounts for the higher peak from the wire header.
- The checkpoint incorporates the Wasm change in `352c67b1` and the paused callback fixture correction in `d98d436c`. Build, all 1,666 unit tests and 14 server tests passed. Ten PSP integration cases covering limits, teardown and paired Matching passed on each CPU backend.
- Completion, cancellation and data packet allocations remain partial. The reference and HLE still differ in live space during some completion callbacks. The pinned inventory records 561 pending pairs and zero unregistered exports. [PPSSPP matching](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/sceNetAdhocMatching.cpp), [Jpcsp matching](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/HLE/modules/sceNetAdhocMatching.java).

## Execution metadata

- Date 2026-12-30
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
