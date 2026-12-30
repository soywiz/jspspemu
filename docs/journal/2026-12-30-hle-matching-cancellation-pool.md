# Apply the guest pool rules to Ad Hoc Matching cancellation

## Problem

Matching sent cancellation packets even when the guest pool was exhausted. It also sent packets for known peers with no request or session to cancel. A client whose pool could not receive a rejection never retransmitted its outstanding join request.

## Change

Cancellation reserves a packet before releasing any options held by the outstanding handshake. Cancelling an outgoing request or leaving a session clears the local state even if the notification cannot fit. A rejection that cannot fit leaves the incoming request available for a later call. Cancelling an idle known peer succeeds without sending a packet.

Incoming rejection, cancellation and departure events reserve a packet in the guest pool and verify that the sender is participating in the corresponding request or session. Join retries continue while the request is pending, so a client can recover from a missed rejection. Repeated joins from the same pending peer still produce only one request callback.

## Verification

- Two copies of the original Ridge Racer PRX used guest PDP syscalls to connect. The original and HLE agreed on return values, available space and callbacks in 16 paired cases per CPU backend. They covered idle peers, incoming and outgoing requests, cancellations before the responder received confirmation, established peers, exhausted sending and receiving pools, and peer-to-peer rejection. An exhausted sender omitted the packet. An exhausted receiver omitted the callback. A repeated join let the responder reject the request again once the receiver recovered.
- The new guest regressions failed on the previous build. They now verify cancellation while options still occupy the pool, successful rejection with options after a failed attempt, suppression of an idle cancellation, local departure under exhaustion, and reuse of the original options on join retry. Build, all 1,669 unit tests and 14 server tests passed. Ten PSP captures covering limits, teardown and paired Matching passed on each CPU backend. The paired matching2 capture verified delivery of nonempty rejection options.
- Temporary roster and reply packet allocations and bulk data allocations remain partial. The reference allocates a separate roster packet during an established departure. The inventory records 561 pending pairs and zero unregistered exports. [PPSSPP matching](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/sceNetAdhocMatching.cpp), [Jpcsp matching](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/HLE/modules/sceNetAdhocMatching.java).

## Execution metadata

- Date 2026-12-30
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
