# Restore pending ad hoc socket calls from save states

## Problem

The ad hoc wait queue held ordinary JavaScript closures for blocking socket calls. The persistent state writer rejected the first pending closure and kept only an in-session fallback. A partially completed PTP send also kept its byte count in a captured variable outside the saved state. An offline PTP handshake waiting for its next retry exposed another unregistered closure after the wait queue was fixed.

## Change

Register the PDP, PTP and socket poll callbacks with the existing save-state registry. Their parameters carry the socket identity, guest buffers and send progress needed to resume the request. Store the remaining PTP connection attempts with the scheduled callback. The existing kernel wait queue keeps its timeout, thread wakeup and cancellation behavior.

PPSSPP keeps the guest arguments in a socket request that its blocking handler can retry. Jpcsp delegates the receive to the PDP socket object, which keeps the request while waiting for data. [PPSSPP blocking PDP receive](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/sceNetAdhoc.cpp#L1203) · [Jpcsp receive export](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/HLE/modules/sceNetAdhoc.java#L821)

## Verification

- The new regression exercises guest imports on interpreter, JavaScript JIT and Wasm through the public Memory Stick save and load operations. It checks datagram contents, sender MAC and port, poll readiness and expiry, socket deletion, local PTP accept and receive, resuming a partial send, and refusing a connection after restoring its remaining retry. Before the fixes, the first save failed on the socket wait callback and the offline connection save failed on the clock callback.
- Booted the local European releases of WipEout Pulse and Ridge Racer. Called the blocked receive through each game's original linked `sceNetAdhocPdpRecv` import, saved to the emulated Memory Stick, reloaded and delivered a loopback packet. All three CPU backends returned the expected payload and sender fields. The preceding revision fell back to an in-session state in WipEout Pulse on the JavaScript JIT.
- The web build passed, along with 1,684 unit tests and 14 server tests. Eight PSP autotest cases passed on each backend, covering PDP, loopback, alerts, PTP, and the paired leave, close, flush and poll captures.
- The pinned PPSSPP and Jpcsp inventory still reports 562 pending pairs and zero unregistered pairs. The PDP review records the save behavior. Physical allocation overhead remains unverified. Saving during an active external ad hoc session is still unavailable by design.

## Execution metadata

- Date 2026-12-30
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
