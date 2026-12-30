# Track PSP NP roster requests and offline results

## Problem

PSP games could initialize the NP Service pool, but the roster imports could neither hold a request nor report an offline result. PPSSPP `29f0a23` reports fixed request IDs and unimplemented roster operations. Jpcsp `00ac4d6` returns invented friends and blocked players. The PSP error catalog identifies separate results for an unavailable request ID, an aborted request, and the offline service. [PPSSPP roster imports](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/sceNp.cpp#L691) · [Jpcsp roster imports](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/HLE/modules/sceNpService.java#L101) · [PSP error values](https://docs.rs/pspsdk/latest/src/pspsdk/sys/error.rs.html#1447)

## Change

The three lifecycle imports create, abort and delete real requests in the NP Service guest memory pool. The pool reports live occupancy and its peak. A new request gets a distinct positive ID. Abort preserves the request until the caller deletes it. Service termination releases all requests with the pool. The friend and block counts and entry queries validate the request and report the offline or aborted result. Error returns preserve the guest buffers.

LittleBigPlanet, MotorStorm Arctic Edge and Invizimals call the friend count before the friend entry request. Their call sites pass a four-byte options block to both queries. LittleBigPlanet and MotorStorm use the corresponding block-list imports. WipEout Pulse, Invizimals and MotorStorm call Create without setting up a dedicated parameter. Invizimals passes the returned ID to Abort and Delete. The retail code supplied stronger evidence for Create's argument count than the incidental register in PPSSPP's comment. Invizimals advances 40 bytes per returned friend record where Jpcsp uses 36. This batch leaves roster records unpopulated because it has no signed-in service.

## Verification

- The three guest regressions first failed at the unimplemented Create import. The fixed pool suite passed 12 of 12. It verifies separate request IDs, exhaustion, the peak and free bytes, valid and invalid options, untouched output buffers, abort and deletion, save-state restore, and a fresh pool after Term.
- A standalone PSP ELF passed through the Node headless loader on dynarec, interpreter, and Wasm. A second probe loaded the European Invizimals disc normally and executed its own guest request and cleanup routines on all three engines. Those routines observed `0x80550A07` from the friend count and successfully aborted and released the corresponding ID. The first attempt read the title ID from the wrong object, so it stopped before the request. The successful probe checked the loader's disc ID and expected instructions before invoking guest code.
- The production build, 1,571 unit tests, and 14 local server tests passed. The PSP captures `net/npauth/ticketparam`, `net/inet/offline`, and `net/primary/ether` passed on all three engines. These captures cover related network behavior. The roster specifically is covered by the ELF and Invizimals probes.
- The pinned audit reports 545 pending pairs and zero missing candidate registrations. It now includes three additional retail imports whose pinned reference tables contain only null or unimplemented handlers. The seven roster calls in this batch remain partial. Live PSN, physical PSP allocation sizes, and hardware error ordering remain unverified. The emulator charges 32 bytes per local request for its own pool accounting.

## Execution metadata

- Date is 2026-12-30.
- Provider is OpenAI.
- Exact model is Unavailable (not exposed by runtime).
