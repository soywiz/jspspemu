# Retry unacknowledged Ad Hoc Matching data

## Problem and change

Matching queued each bulk message once and reported `DATA_TIMEOUT` when no acknowledgment arrived. A lost data packet or acknowledgment therefore left a reachable peer unable to finish the send. The PSP timeout capture measures the data deadline as the configured resend interval multiplied by the initialization count, with peer expiration able to end the send earlier. PPSSPP uses that deadline when the peer has left and documents that its older protocol has no wire acknowledgment. [PSP timeout capture](../../data/pspautotests-disabled/tests/net/adhoc/pair/vanishtiming_host.expected) · [PPSSPP bulk send and timeout](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/sceNetAdhocMatching.cpp#L410)

A pending send retains a copy of the sequence and payload. At the configured resend interval it can queue one retry in the existing transmitter and reserve its packet in the Matching pool. The deadline stays fixed. A duplicate accepted sequence is acknowledged again and does not enqueue a second guest callback. A late acknowledgment cancels and frees a queued retry immediately. Stop clears the receive sequence records and cancels all sends. Abort stops waiting and cancels queued retries while allowing the accepted initial transmission to finish.

## Verification

- The six expanded guest regressions failed on the previous build. Across JavaScript JIT, interpreter and Wasm, one fixture observed only the initial send after dropping it and the other delivered a second callback for a duplicate sequence. All 36 focused cases pass after adding retries and duplicate suppression. They cover lost data, lost acknowledgments, a late acknowledgment with a retry still queued, pool reclamation, and Stop cleanup.
- Two copies of the European Metal Slug XX disc `ULES01429` used the game's SendData import at `0x08883e10` with a local transport on all three engines. With the first data transmission and first acknowledgment discarded, five- and seventeen-byte payloads each took three data transmissions and two acknowledgments. The receiver delivered the original bytes once, the sender received one completion callback, and both pools recovered their original free space. A send with no drops took one transmission and a permanently oversized packet timed out.
- Filling the Metal Slug XX receiver pool delayed delivery until the next attempt on all three engines. The first transmission received no acknowledgment. Releasing the reservation allowed the full payload to arrive once and returned the pool to 32,416 free bytes.
- Each backend passed four PSP captures covering Matching validation, paired data and acknowledgments, abort, and timeout on peer departure. The JavaScript JIT also passed the ten-round `vanishtiming` capture, including the case in which peer expiration cancels the data timeout. After rebasing onto `6f17b585`, the web build, 1,713 unit tests and 14 server checks passed.
- The pinned audit records 561 pending pairs and zero unregistered exports. SendData retains the partial classification. The reference capture constrains the guest timeout. The exact physical retry frame timing and pool charges remain unverified.

## Execution metadata

- Date 2026-12-30
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
