# Store pending PDP data in the shared network pool and support chained buffers

## Problem

Pending PDP data lived in host arrays and did not affect the common pool reported by `sceNetGetMallocStat`. The two firmware interface libraries also lacked `sceNetMCopydata` at `0x9A6261EC` and `sceNetMFreem` at `0xF56FAC82`. The original European Ridge Racer network module calls `sceNetMFreem` once for every packet in its queue drain. It advances the queue link at offset 4 independently of each packet's fragment link at offset 0. Jpcsp's interface code describes both operations and its buffer layout identifies the data pointer and length at offsets 8 and 12. [Firmware exports for sceNetIfhandle_lib](https://pspdev.github.io/psplibdoc/modules/ifhandle.prx_sceNetIfhandle_lib.html) · [Firmware exports for sceNetIfhandle_driver](https://pspdev.github.io/psplibdoc/modules/ifhandle.prx_sceNetIfhandle_driver.html) · [Pinned Jpcsp interface code](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/HLE/modules/sceNetIfhandle.java#L435)

## Change

When a common pool is active, each queued PDP payload occupies that pool until it is read or its socket is closed. An undersized receive leaves the packet and its allocation queued. A datagram that exceeds either the socket capacity or the shared pool is discarded. The receive path accepts older save states whose packets are host arrays. Pool lookup in Ad Hoc, Inet and interface allocation also avoids initializing the common module as a side effect when it was never started. The descriptor charge for an empty datagram and the aligned payload allocation are emulator costs. Physical PSP allocation overhead is still unverified. [PSP PDP behavior](https://www.ppsspp.org/docs/development/adhoc/api/scenetadhoc/#sceNetAdhocPdpRecv) · [PSP network pool architecture](https://www.ppsspp.org/docs/development/adhoc/on-the-psp/)

Both interface libraries share the two new handlers. Copy data can skip bytes and empty fragments and validates the whole requested span before writing. Free releases owned fragments while leaving the separate packet chain alone. Firmware validation errors and non-interface buffers remain unverified. The audit keeps both library pairs and PDP receive as partial. It contains 556 pending pairs, comprising 254 explicit placeholders and 302 partial functions, with all pending pairs registered.

## Verification

- The new guest tests failed on the previous build with missing interface imports and unchanged PDP pool use. The final focused run passed all 89 checks. It exercises allocation pressure and both interface library names. A first full unit run exposed a persistent state that referenced a common module created implicitly by the receive path. The current module lookup keeps the same initialized libraries, and the fresh-launch state test now covers both pool-backed and older-style pending packets.
- An offline guest probe saved and restored pending PDP bytes through the emulator on JIT, interpreter and Wasm. Reading the restored packet delivered the original bytes and released its restored allocation.
- A diagnostic guest thread used the disc's existing allocator stubs and called the original Ridge Racer queue drain routine on all three engines. Two packets with four total fragments held 320 bytes. The original loop returned all 320 bytes to the pool, retained the high-water mark and cleared the queue record. This directly tested the disc's queue path. No full Ridge Racer race or original game call to `sceNetMCopydata` was verified.
- After fast-forwarding over the CPU backend resume change in `e9b44f0f`, the production build, all 1,596 unit tests and all 14 local server tests passed. Each engine passed seven PSP captures covering PDP, Ad Hoc loopback, limits, paired basic communication, paired queue flow, paired disconnect behavior and offline Inet.

## Execution metadata

- Date `2026-12-30`
- Provider `OpenAI`
- Model `Unavailable (not exposed by runtime)`
