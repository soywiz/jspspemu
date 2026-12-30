# Charge Ad Hoc Matching announcements and keepalives to the guest pool

## Problem

Ad Hoc Matching kept the announcement payload in host memory. Games could start advertising or change an announcement after exhausting the PSP variable pool. Peak and free space statistics omitted the buffers reserved during a running session.

## Change

Start and Start2 reserve an announcement of 12 bytes plus the payload in host and peer-to-peer modes, including when the payload is empty. Client mode ignores announcement data. All modes attempt a 10-byte keepalive reservation. The original module starts successfully when this reservation fails. An announcement that cannot fit returns `0x80410809`.

SetHelloOpt reserves the replacement before releasing the previous announcement. On exhaustion the previous payload remains available, and a successful replacement can temporarily raise the peak. Stop releases both buffers. A failed event thread allocation also releases the reservations and leaves the context stopped.

## Verification

- The original Ridge Racer `pspnet_adhoc_matching.prx` and HLE agreed on 156 observations per CPU backend. The probe covered all three modes, valid empty and nonempty announcements, replacement under exhaustion, keepalive exhaustion, peak and free bytes, and Stop. It compared logical payload bytes. The older PRX reports logical size and rejects client GetHelloOpt. The physical PSP matching capture establishes the 16-byte trailer on nonempty host queries in the existing HLE, and client GetHelloOpt now reports an empty announcement. Malformed option arguments were excluded from the comparison.
- The European Metal Slug XX disc reached its Ad Hoc Control callback on interpreter, JavaScript and Wasm. Calls through the game's Start, SetHelloOpt and Stop imports charged 56 bytes, reduced the live charge to 48 bytes and recovered the full reservation on Stop. The probe used the game's imports from a guest test thread.
- The three guest regressions failed on the previous build at the exhausted host Start. They now pass with the variable pool boundary cases, the modern query trailer, restart, and event thread allocation rollback. Build, 1,656 unit tests and 14 server tests passed. Seven PSP integration cases covering Start2, limits, teardown and paired matching passed on each CPU backend.
- The inventory generated from the pinned PPSSPP and Jpcsp trees lists 561 pending pairs and zero unregistered exports. Pool statistics retain partial status for queued message and callback allocations. The probe verified keepalive allocation and the Start result under exhaustion. It did not establish the packet schedule in that case. [PPSSPP matching](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/sceNetAdhocMatching.cpp), [Jpcsp matching](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/HLE/modules/sceNetAdhocMatching.java).

## Execution metadata

- Date 2026-12-30
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
