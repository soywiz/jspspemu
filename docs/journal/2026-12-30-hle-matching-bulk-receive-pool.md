# Enforce the receive buffer for Ad Hoc Matching data

## Problem and change

`sceNetAdhocMatchingCreate` reserved a guest receive buffer, but Matching delivered bulk packets of any size. The receive path also acknowledged packets before reserving space for the guest callback. PPSSPP receives data through a PDP buffer of the size declared by the game and only processes successful receives. It copies bulk payloads into a queued event for the handler. [PPSSPP input loop](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/sceNetAdhocMatching.cpp#L1261) · [PPSSPP bulk receive](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/sceNetAdhocMatching.cpp#L1013)

Matching checks that the opcode, sequence word and payload fit the declared receive capacity. An accepted callback reserves a word-aligned payload in the guest variable pool using the existing option-packet allocator. The allocation remains live until the guest callback returns. The receiver acknowledges the packet only after it has queued the event. An oversized packet or one that cannot allocate its event leaves the existing sender timeout in effect.

## Verification

- The guest regression failed on the previous build because a 65-byte packet reached a 64-byte receiver. The 36 focused cases now pass on JavaScript JIT, interpreter and Wasm. They check oversized packets, a full receiver pool, absence of an acknowledgment for dropped packets, payload ownership during the callback, and reclamation after return.
- Two copies of the European Metal Slug XX disc `ULES01429` used the game's SendData import and a local transport on all three engines. With a 64-byte receive buffer, the sender timed out on a 60-byte payload. A 59-byte payload arrived intact, was acknowledged and raised the receiver's peak to 392 bytes. The receiver returned to 32,416 free bytes. This probe drove the PSP imports through guest threads.
- A separate Twisted Metal: Head-On receiver trace used the unmodified European disc's 6,065,584-byte share through the normal USB/WLAN launch path. Its game log reported `0x80020148` for the wrapped IFHANDLE module in the `Hardware Init` thread before the guest called any `sceNet` function. The earlier `sceUtilityGameSharingGetStatus` result `0x80110005` agrees with the inactive-dialog PSP capture. Twisted Metal's shared match remains blocked at module loading. [PSP dialog status capture](../../data/pspautotests-disabled/tests/utility/dialog/status.expected)
- The three engines passed four PSP captures each, covering Utility dialog status, Matching validation and the paired data, acknowledgment and abort flows. The web build, 1,712 unit tests and 14 server checks passed after rebasing onto `2573c5a5`.
- The pinned inventory still records 561 pending pairs and zero unregistered exports. The bulk receive check uses the reference buffer limit. Exact physical bulk pool charges, radio retry behavior and temporary room-roster replies remain unverified.

## Execution metadata

- Date 2026-12-30
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
