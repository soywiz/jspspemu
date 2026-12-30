# Track NP lookup transactions and report missing sign-in

## Problem and change

The PSP NP Service module could allocate roster requests, but lookup transactions still used unresolved imports. PPSSPP `29f0a23` returns a fixed lookup ID and accepts SmallStorage without fetching data. Jpcsp `00ac4d6` marks the transaction and query calls unimplemented. [PPSSPP lookup imports](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/sceNp.cpp#L668) · [Jpcsp lookup imports](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/HLE/modules/sceNpService.java#L223)

The European Patapon 3 executable passes `NPWR01755` as the transaction title. The European LittleBigPlanet executable copies its title `NPWR00500` as nine bytes. Patapon 3 passes the positive transaction ID, the data pointer, a 32-bit capacity, a length pointer and a null options argument to SmallStorage. The worker destroys the transaction after the call. Its cancellation path passes the same ID to Abort. LittleBigPlanet explicitly handles `0x80550705` when requesting a user profile. This is the documented NP Community no-login result. [PSP NP Community errors](https://docs.rs/pspsdk/latest/src/pspsdk/sys/error.rs.html#1364)

Create binds a lookup transaction to the title and charges the existing NP Service pool. Abort changes that transaction's status and Destroy returns its space. Profile and storage lookups return the missing-session or aborted result and preserve caller outputs. Both request families contribute to the same pool statistics and retain their state across a save. The physical PSP request charge, optional profile outputs, and authenticated lookups remain unverified.

## Verification

- The three new guest regressions first failed on the unresolved Create import. The fixed pool suite passed 15 of 15. It covers shared capacity, trackable IDs, title and output bounds, no-login and aborted results, unchanged outputs, destruction, save-state restore and service termination.
- The headless loader opened the local European Patapon 3 disc and executed its own guest storage worker with a test job. The worker created and destroyed the transaction, recorded `0x80550705` and a zero response length, and preserved the data sentinel. A probe used the imports from the loaded LittleBigPlanet executable and observed the exact no-login result checked by its caller. Both probes passed on JavaScript dynarec, interpreter, and Wasm.
- The production build, all 1,574 unit tests, and all 14 local server tests passed. The captured PSP cases `net/npauth/ticketparam`, `net/inet/offline`, and `net/primary/ether` passed on all three engines. Those fixtures cover related network behavior. The game probes exercise the lookup imports directly.
- The pinned audit reports 547 pending pairs and zero missing candidate registrations. It now includes AbortTransaction and LookupUserProfile, which retail executables call and the pinned reference tables leave null or unimplemented. All five lookup imports retain partial status.

## Execution metadata

- Date is 2026-12-30.
- Provider is OpenAI.
- Exact model is Unavailable (not exposed by runtime).
