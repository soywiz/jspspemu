# Close infrastructure networking before releasing the common pool

## Problem

`sceNetTerm` released the common pool while the Internet socket table and APCTL worker could still be active. A blocked UDP receive stayed pending and the old socket survived the shutdown. APCTL could also continue a scan after the pool had been released.

## Change

Close guest Internet sockets and pending connections before releasing the common pool. Finish a receive on a closed descriptor with its existing bad-descriptor result. Interrupt poll and select waits that requested no descriptors. Release the access point dialog handler, cancel APCTL work and close the infrastructure link. Explicit Internet and APCTL shutdown calls use the same cleanup and keep their individual timing.

PPSSPP calls APCTL teardown from the common network shutdown. Its Internet teardown is left as a TODO. Jpcsp's common shutdown returns success directly. The JSPspEmu change follows the lifetime of the socket bitmap allocated from the common pool. [PPSSPP common shutdown](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/sceNet.cpp#L995) · [Jpcsp common shutdown](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/HLE/modules/sceNet.java#L238)

## Verification

- The new guest regression failed on the blocked receive with the preceding revision. Interpreter, JavaScript JIT and Wasm now wake the receiver and an empty poll, cancel the pending scan, release user and kernel allocations, and reopen the same socket and access point dialogue twice.
- Booted the local European releases of Test Drive Unlimited and LittleBigPlanet. For each CPU backend, called the game's linked network imports to connect to a loopback relay, block in UDP receive, run `sceNetTerm` and reconnect. Both titles opened a fresh DHCP lease and a fresh socket on the second cycle. Test Drive Unlimited reproduced the teardown failure on the preceding revision.
- Eight PSP autotest cases passed on each backend, covering infrastructure scans, offline behavior, UDP, poll, blocking waits, sizes and timing.
- After rebasing onto the CPU backend selection change, the build, 1,690 unit tests and 14 server tests passed. The two retail probes and eight infrastructure captures passed again on each backend, along with the ad hoc loopback and socket ID captures.
- The pinned PPSSPP and Jpcsp inventory still reports 562 pending pairs and zero unregistered pairs. Exact firmware shutdown ordering, resident device resources and hardware scheduling remain unverified.

## Execution metadata

- Date 2026-12-30
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
