# Deliver Matching2 server information from the public directory

## Problem and change

The Matching2 directory parser retained agent IDs, but games could not request the accompanying status. The pinned PPSSPP handler guesses at the callback fields. Jpcsp gives the guest a fixed request ID and leaves the operation unimplemented. The European Phantasy Star Portable 2 callback reads its six arguments as context ID, request ID, event, result, data pointer and caller data. It reads a 16-bit ID and one-byte status from the four-byte response. Patapon 3 writes the assigned request ID to its pending table and removes that entry on event 1. Invizimals, Patapon 3 and Phantasy Star Portable 2 each pass just the request ID to Abort. [PPSSPP 29f0a23](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/sceNp2.cpp#L387) · [Jpcsp 00ac4d6](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/HLE/modules/sceNpMatching2.java#L359)

The directory now retains each advertised status alongside its server ID. GetServerInfo creates a request and delivers that data in a deferred guest callback using the caller's GP and either per-request or context-default options. Abort reports the PSP abort result with an empty data pointer. Stopping or destroying a context discards its pending requests. The response block belongs to the guest pool and remains allocated during the callback. Unknown status values and older saves with only numeric IDs can still list servers. An information query for such an ID reports that the status is unavailable until discovery refreshes the directory. [PSP Matching2 error values](https://docs.rs/pspsdk/latest/src/pspsdk/sys/error.rs.html#1505) · [Server status values in the PS3 reference](https://github.com/RPCS3/rpcs3/blob/master/rpcs3/Emu/Cell/Modules/sceNp2.h)

## Verification

- The three expanded relay tests initially failed on the missing default-request options import. Two guest consoles now exchange the directory over virtual TCP and exercise asynchronous success, unknown IDs, abort, default options, context isolation, and a queued callback across save and restore. The tests passed on JavaScript dynarec, interpreter, and Wasm.
- The public Patapon 3 HTTPS directory returned agent 1 with status `alive`. The normal headless loader ran the original Patapon 3 server-info request and callback against that response supplied as a fixture on all three engines. The callback received server 1 and status 1, and the game cleared its pending request record. The automated relay test separately verifies the guest HTTP transport. [Public Patapon 3 directory](https://static-resource.np.community.playstation.net/np/resource/psp-title/NPWR01755_00/matching/NPWR01755_00-matching.xml)
- The production build, all 1,574 unit tests, and all 14 local server tests passed on top of `b7d26830`. The captured PSP cases `net/npauth/ticketparam`, `net/http/http`, `threads/callbacks/create`, and `threads/callbacks/notify` passed on all three engines. These cover the related transport and callback paths.
- The pinned audit reports 549 pending pairs and zero missing candidate registrations. It now includes AbortRequest and SetDefaultRequestOptParam, which the pinned implementations leave null or unimplemented. The new entries remain partial. Server status reflects the public directory announcement. Actual server reachability, authenticated room operations, signaling, firmware request timing and optional application request IDs remain unverified.

## Execution metadata

- Date is 2026-12-30.
- Provider is OpenAI.
- Exact model is Unavailable (not exposed by runtime).
