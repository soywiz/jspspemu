# Keep the Ad Hoc Matching completion packet live through both callbacks

## Problem

The initiator waited for a Complete echo before establishing the session and freed its Accept packet after the first callback. The accepting console established the session without reserving space for the incoming confirmation, so it could report success even with a full pool.

## Change

The initiator establishes the session from Accept, delivers the Accept and Complete callbacks in order, and retains the incoming packet through both callbacks. It acknowledges a repeated Accept without delivering either callback again. The accepting console reserves space for the received Complete packet before establishing the session. If the pool is full, its pending acceptance retries. The peer can acknowledge that retry once the pool has space. The departure callback also carries its received packet in the guest pool until the callback returns.

## Verification

- Two copies of the original Ridge Racer PRX used guest PDP syscalls to connect. The original and HLE agreed on callback order, arguments and payloads at five option lengths on all three CPU engines. Both kept the Accept allocation live during the initiator's Complete callback. Live pool space agreed in four of the five Complete cases on both sides. The 17-byte case differed by eight bytes, and two departure observations also differed by eight bytes because of allocation layout and temporary replies.
- With the accepting console's pool held at zero bytes free, both implementations completed the initiator's callbacks and left the accepting side pending. Releasing the reservation let a repeated Accept finish the connection without repeating the initiator's callbacks. A separate direct P2P comparison reproduced the same behavior and matched live callback pool readings.
- The guest regression failed on the previous build because Accept released its packet before Complete. It now covers the shared packet lifetime, completion while the accepting pool is exhausted, the retry, and departure cleanup. Build, all 1,666 unit tests and 14 server tests passed. Ten PSP captures covering limits, teardown and paired Matching passed on each CPU backend.
- Temporary reply, cancellation and data packet allocations remain partial. The pinned inventory records 561 pending pairs and zero unregistered exports. [PPSSPP matching](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/sceNetAdhocMatching.cpp), [Jpcsp matching](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/HLE/modules/sceNetAdhocMatching.java).

## Execution metadata

- Date 2026-12-30
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
