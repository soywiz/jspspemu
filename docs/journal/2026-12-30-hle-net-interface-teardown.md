# Close network interfaces before freeing the common pool

## Problem

The public `sceNetTerm` HLE released guest memory while the interface driver still held queued packets, Ethernet records and the associated semaphores. The next session could see a packet backed by released memory or fail to create a handle that the driver still tracked. The disc import audit found `sceNetInit` in 110 of 156 parsed game executables and `sceNetTerm` in 108.

## Change

The public teardown now runs the same interface cleanup as the driver's termination export before releasing memory. It removes Ethernet records, clears the receive and transmit queues for registered handles and deletes their semaphores. It also deletes an active driver VPL. Waiting VPL allocators receive `WAIT_DELETE` before draining the queues could hand them blocks from the closing pool.

## Verification

- The new guest regression returned an old receive buffer after teardown on all three CPU backends before the fix. It now verifies three initialize and terminate cycles, both pool routes, reuse of the same handle, queue cleanup, deletion of both interface semaphores, and `WAIT_DELETE` with the allocation output untouched.
- The original Ridge Racer and WipEout Pure user PRXs call interface termination before deleting the pool. A second Ridge Racer probe loaded the original user and interface PRXs and compared them with calls through the game's own HLE imports. Both routes drained the receive queue and recovered all user RAM over two cycles per backend. The old interface PRX retained the device semaphores in this setup. HLE reclaims its own handles and semaphores so a later network session can start cleanly.
- The web build, 1,673 unit tests and 14 server tests passed on top of `71eddbf4`. Running the new regression on the shared guest memory singleton affected a later Wasm interrupt test. The regression now uses its own guest memory and pauses automatic dispatch while driving the two threads. Five PSP captures passed on each CPU backend. They covered offline Inet, Ad Hoc loopback, teardown and PDP, and Ethernet address utilities.
- The pinned audit records 561 pending pairs and zero unregistered exports in scope. Worker scheduling and newer firmware initialization remain partial. The reference PRXs passed their stack sizes to the kernel and left the previous reservation allocated after repeated initialization. JSPspEmu keeps its existing pool reuse behavior. WipEout Pure also called the unresolved legacy WLAN command `0x8D5F551B`, which is a placeholder in Jpcsp and remains unimplemented. [PPSSPP networking](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/sceNet.cpp#L1031) · [Jpcsp interface module](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/HLE/modules/sceNetIfhandle.java#L484) · [Jpcsp WLAN module](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/HLE/modules/sceWlan.java#L1071)

## Execution metadata

- Date 2026-12-30
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
