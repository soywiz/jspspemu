# Account for allocations in the common network pool

## Problem

`sceNetGetMallocStat` and its interface aliases returned the full pool capacity as both peak usage and free space. The interface driver allocated its blocks directly from user RAM. Software checking the network pool could see no change after allocating or freeing a block. PSP documentation defines the second word as the largest amount ever in use. The offline PSP capture checks the capacity and the ranges of the other two words. [PSP networking API](https://www.ppsspp.org/docs/development/adhoc/api/scenet/#scenetgetmallocstat) · [PSPSDK](https://pspdev.github.io/pspsdk/pspnet_8h.html)

## Change

The interface driver's allocations use the reserved network pool while it is active. The allocator keeps the 32-byte pool header and partition padding outside the usable range. The public and internal queries report live free space and retain the high-water mark when memory is freed. The Inet socket descriptor bitmap also uses the pool and releases its bytes on termination. A resize with live allocations returns the memory error so it cannot invalidate addresses held by the guest. The standalone driver allocation path remains available to callers that start without a common pool.

The descriptor bitmap is a 32-byte implementation detail based on the 256 possible descriptor values. It provides actual backing for the descriptor allocation search. The PSP hardware capture gives a range for startup use and does not establish exact byte counts. Packet buffers and firmware worker allocations still need accounting. The audit retains the three query exports as partial. It contains 551 pending pairs with all of them registered.

## Verification

- The new regression failed on the old build in JIT, interpreter and Wasm because the empty pool reported a full peak. All 19 network utility tests passed once the driver shared the pool. The regression checks exhaustion, ownership, address reuse, a failed resize, current free space, peak usage, termination and save-state restoration on every engine. The first save-state attempt used an emulator with no guest symbols and was rejected by the normal state entry point. The test now uses the existing headless symbol fixture convention and restores a registered guest thread.
- A diagnostic guest thread called the original Ridge Racer network wrapper and both original interface import stubs. On all three engines, allocating 384 bytes lowered the free count by 384 without drawing from the main user partition. Freeing the block restored available bytes and retained the 384-byte peak. The harness directly exercised the disc module without entering a multiplayer race.
- The production build, all 1,589 unit tests and all 14 local server tests passed. The PSP captures `net/inet/offline`, `net/inet/sizes`, `net/adhoc/apctlinit`, `net/adhoc/socketids` and `net/primary/ether` passed on each engine.

## Execution metadata

- Date `2026-12-30`
- Provider `OpenAI`
- Model `Unavailable (not exposed by runtime)`
