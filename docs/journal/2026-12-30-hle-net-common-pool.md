# Reserve the common network pool in guest RAM

## Problem

`sceNetInit` stored a pool size and advanced the guest clock. It returned success even when the requested pool exceeded all remaining guest RAM. WipEout Pulse requests `0x20000` bytes on entry to ad hoc play. The captured offline PSP test observes a usable capacity of `0x1ffe0`, which accounts for the pool header. PPSSPP reserves the pool in user memory and returns `0x80020190` on allocation failure. Jpcsp stores the requested capacity. [Pinned PPSSPP implementation](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/sceNet.cpp#L1039), [pinned Jpcsp implementation](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/HLE/modules/sceNet.java#L233), [PSP networking interface](https://www.ppsspp.org/docs/development/adhoc/api/scenet/#scenetinit)

## Change

The initializer reserves an aligned block of guest user RAM. Repeated initialization can reuse or resize the current reservation. If a replacement is needed, the emulator releases the old block after the new allocation succeeds. Failure preserves the current pool and its reported capacity. `sceNetTerm` releases the block after the existing ad hoc cleanup. The guest still sees the requested capacity minus the 32-byte header, independently of partition alignment.

The regenerated inventory lists 535 pending pairs across 103 libraries. The three new entries describe remaining work on `sceNetInit`, `sceNetTerm` and `sceNetGetMallocStat`, which already had local handlers.

## Verification

- The guest test initially returned success on an oversized allocation on all three engines. All 16 focused network utility tests now pass. The new cases check invalid arguments, allocation failure, free RAM, repeated requests, relocation around an occupied block, shrinking and repeated termination.
- A synthetic PSP ELF loaded through the Node headless entry point used `sceKernelTotalFreeMemSize` to observe the allocation, failed resize, successful resize and release. It passed on JavaScript JIT, interpreter and Wasm. A separate save-state probe restored an in-use pool and successfully released it on each engine.
- The captured PSP cases `net/inet/offline`, `net/adhoc/socketids`, `net/adhoc/loopback`, `net/adhoc/ctlinit`, `net/adhoc/apctlinit` and `net/primary/ether` passed on all three engines. After rebasing onto the WebKit change in `main`, the build and all 1,519 unit tests and 14 server tests passed.
- The rebased Wasm build passed `net/inet/offline`, `net/adhoc/socketids` and `gpu/primitives/lines`. The graphics capture needed a separate run with local WebGPU access after the sandbox failed to acquire an adapter.
- A fresh launch of the European WipEout Pulse disc in Chromium with the updated Wasm build entered the ad hoc menu. Its request for `0x20000` bytes succeeded and the game opened its PDP socket on port 3659.

## Remaining risks

The emulated pool has no firmware callout or interrupt workers. Peak and free statistics still lack accounting for individual networking allocations. The PSP's exact behavior on repeated initialization and implicit infrastructure teardown needs hardware evidence.

## Execution metadata

- Date — 2026-12-30
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
