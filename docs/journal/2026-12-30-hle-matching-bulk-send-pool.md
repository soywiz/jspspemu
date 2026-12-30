# Reserve bulk Ad Hoc Matching sends in the guest pool

## Problem

`sceNetAdhocMatchingSendData` copied outgoing data into a host array. The guest could continue queuing sends when its Matching variable pool had no free blocks. Pool statistics omitted queued sends, and stopping a context left transmission timers pending.

The local disc inventory contains 17 titles importing this function, including Gran Turismo, Metal Gear Solid Peace Walker and Metal Slug XX. The older Ridge Racer module exports the room handshake but does not export bulk sending. A nominal PDP frame with its observed opcode 5 produced a cancellation callback, so that module could not validate the bulk packet format or pool lifetime. PPSSPP allocates a five-byte header and the outgoing payload until submission to PDP. Jpcsp delegates the send to its matching object. [PPSSPP bulk send](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/sceNetAdhocMatching.cpp#L410) · [Jpcsp SendData](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/HLE/modules/sceNetAdhocMatching.java#L332)

## Change

Each accepted send reserves its payload and the five-byte packet header in the Matching variable pool. The sender receives `0x80410809` when the reservation fails, leaving the peer available for a retry. The transmitter releases the packet after submission. Stop removes queued sends and acknowledgments and releases their reservations. An explicit AbortSendData keeps the queued packet and stops waiting for its acknowledgment, as covered by the existing paired PSP capture.

## Verification

- The three-console syscall regression returned success on an exhausted pool before the change. It now verifies the error, retry, busy result, copied payload, reclamation after submission and cleanup when Stop precedes submission. All 36 focused cases passed. The first exhaustion setup tried to consume the total free space with one allocation. It was changed to exhaust separate free blocks after the allocator rejected that contiguous request.
- Two copies of the European Metal Slug XX disc `ULES01429` used the EBOOT's real SendData import at `0x08883e10` with a local transport. On JavaScript JIT, interpreter and Wasm, five- and seventeen-byte sends reserved 24 and 32 pool bytes, delivered the original first byte after the guest overwrote its source buffer, and produced the matching acknowledgment. The sender returned to 32,384 free bytes. This probe drove the game's imports from guest threads and did not play a multiplayer level.
- Four PSP captures passed on each engine. They covered Matching validation, peer data and its acknowledgment, busy and abort behavior, and the sender timeout after a peer left. The web build, 1,712 unit tests and 14 server tests passed after rebasing onto `efbf154f`.
- The pinned inventory records 561 pending pairs and zero unregistered exports. SendData has a partial review entry because its allocation size and retry behavior on physical hardware have yet to be verified. Incoming bulk data and temporary room-roster replies remain open.

## Execution metadata

- Date 2026-12-30
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
