# Keep the Ad Hoc Matching player list synchronized

## Problem

The host stopped advertising after its first successful handshake. A later client could only join if it had already discovered the host, and clients only saw themselves and the host in `sceNetAdhocMatchingGetMembers`. Leaving while the host was admitting another player could also clear unrelated selection state.

## Change

The host keeps advertising until the configured room has filled. It records incoming requests by MAC address so accepting one request preserves another. After each keepalive interval the host sends the ordered member list to its admitted clients. Clients accept roster updates from their connected host and can exchange Matching data with the siblings in the latest list. A lost roster update is retried at the next interval. Sending, replacing and discarding rosters uses the same guest variable pool as the Matching keepalive buffer.

## Verification

- Loaded three copies of Ridge Racer's original Matching PRX through the normal game loader. Compared them with the HLE on JavaScript dynarec, interpreter and Wasm. All three member lists and the join, accept, completion and leave callbacks matched after both joins, host removal, rejoin and a client departure. Two rejoin captures differed by eight bytes of transient host pool occupancy. The other steady pool readings matched.
- The new guest regression fails on the previous build at the second client's SelectTarget call. It verifies both late and simultaneous joins, room order, an intentionally dropped roster update, rejection of a peer's roster, sibling data and acknowledgments, VPL charges, removal and rejoin on all three engines.
- The web build, 1,676 unit tests and 14 server tests passed. A concurrent run had failed the existing Wasm interrupt-entry assertion. It passed when the unit suite ran alone. Eight PSP Matching captures passed on each backend, including the paired basic, acceptance, arrival order and peer-to-peer flows. The first test invocation selected paired fixtures without their side suffix and looked for nonexistent PRX files. Selecting the host fixture executed each pair.
- The pinned audit records 561 pending pairs and zero unregistered exports in scope. Temporary roster replies and bulk data allocation remain partial. The reference capture runs the original PRX in the emulator. Radio timing and direct communication with physical PSPs were outside that capture. [PPSSPP matching](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/sceNetAdhocMatching.cpp) · [Jpcsp matching](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/HLE/modules/sceNetAdhocMatching.java)

## Execution metadata

- Date 2026-12-30
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
