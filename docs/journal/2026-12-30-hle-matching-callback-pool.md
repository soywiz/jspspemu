# Keep incoming Ad Hoc Matching options live in the guest pool

## Problem

The matching worker allocated callback data after dequeueing it and used kernel memory. That omitted the allocation from Matching statistics and let the guest receive an announcement even when the matching pool could hold the peer record alone. In-process delivery could also enqueue Complete before Accept because sending the reply could reenter the receiver immediately.

## Change

The game receives announcement, join and accept options from allocations in the guest variable pool. Announcements reserve 12 bytes plus their options. Join and accept reserve four bytes plus their options. An empty option still reserves its packet header, and the callback receives a null payload pointer. The worker releases the packet after the callback returns. Stopping or terminating a context discards its queued packets, and packet ownership follows the pool that supplied the allocation.

Accept enters the callback queue before replying to the sender. A synchronous reply therefore delivers Complete after Accept, with the original option bytes.

## Verification

- Two copies of the original Ridge Racer PRX used guest PDP syscalls to connect. Guest handlers read their option bytes and their own pool statistics. The original and HLE agreed on event order, option length and data across payload lengths of 0, 1, 5, 17 and 40 on all three engines. Live free space agreed in every HELLO and Join handler and in four of the five Accept handlers. The 17-byte Accept differed by eight bytes after the original's outbound request changed the allocator layout. At a 328-byte pool capacity both implementations allocated the discovered peer and withheld the HELLO callback because its packet could not fit.
- The regression failed before the change at the missing incoming charge. It now covers the queued and in-flight charges, payload lifetime, empty pool exhaustion, Stop with a packet still queued, and Accept before a synchronously delivered Complete. Build, all 1,662 unit tests and 14 server tests passed. Ten PSP captures covering limits, teardown and paired Matching passed on each CPU backend.
- Outgoing handshake storage and other callback allocations remain partial. The reference keeps an Accept allocation live during the client's Complete handler and reserves an incoming packet for the host's Complete handler. The inventory records 561 pending pairs and zero unregistered exports. [PPSSPP matching](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/sceNetAdhocMatching.cpp), [Jpcsp matching](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/HLE/modules/sceNetAdhocMatching.java).

## Execution metadata

- Date 2026-12-30
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
