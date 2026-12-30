# Reserve Ad Hoc Matching peer records in the guest pool

## Problem

An Ad Hoc Matching context accepted new peers even if its guest pool could not hold another peer record. Pool statistics stayed the same while games discovered and joined other players. The client also discarded its known peer after a timeout, although the original module allowed selecting that peer again.

## Change

The first accepted HELLO or join request from each MAC reserves a 92-byte peer record. The original guest variable pool normally charges 104 bytes after alignment and its header. A peer that cannot fit stays unknown. Repeated announcements and handshakes reuse the record. Cancellation and timeout end membership while retaining the discovered peer record until Stop releases it. Term releases the owning pool.

## Verification

- Two copies of the original Ridge Racer PRX used normal guest PDP syscalls to discover, join and disconnect from one another. The original and HLE agreed on nine stable pool observations per CPU backend, including both sides being established, the retained record after departure and full release on Stop. The host also agreed immediately after receiving a join request. An exhausted client with 96 free bytes omitted the HELLO callback and returned `0x8041080c` when selecting the unknown peer. Both implementations delivered timeout and allowed client reselection.
- The new guest regression failed on the previous build in each CPU backend. It now covers the first peer charge, duplicate traffic, exhaustion, client reselection after timeout and cleanup. Build, all 1,659 unit tests and 14 server tests passed. Ten PSP integration cases covering limits, teardown and paired Matching passed on each CPU backend.
- The original module keeps temporary handshake and callback buffers, which account for the higher allocation peaks. The in-process transport probe also exposed an existing callback ordering difference. The client can observe Complete before Accept when the transport delivers replies synchronously. The Ridge Racer and Burnout Legends modules in the local discs omit SendData and AbortSendData exports.
- Regenerated the inventory against the pinned references. It lists 561 pending pairs and zero unregistered exports. Both matching pool queries retain partial status for callback and outgoing message storage. [PPSSPP matching](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/sceNetAdhocMatching.cpp), [Jpcsp matching](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/HLE/modules/sceNetAdhocMatching.java).

## Execution metadata

- Date 2026-12-30
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
