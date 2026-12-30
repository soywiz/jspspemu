# Account for Ad Hoc Matching receive buffers

## Problem

`sceNetAdhocMatchingInit` recorded a capacity without reserving guest RAM. `sceNetAdhocMatchingCreate` then accepted receive buffers larger than that capacity, and the pool queries always reported zero use. Bomberman uses this library to discover and populate the battle lobby after Game Sharing. The captured PSP `net/adhoc/matching` case establishes the idle pool fields, and the reference documents describe receive buffers allocated from the matching heap. [Pinned PPSSPP matching implementation](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/sceNetAdhocMatching.cpp), [pinned Jpcsp matching implementation](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/HLE/modules/sceNetAdhocMatching.java), [PSP matching capture notes](https://www.ppsspp.org/docs/development/adhoc/api/scenetadhocmatching/)

## Change

Matching initialization reserves a separate, aligned partition of guest RAM and excludes the 32-byte header and alignment padding from the usable pool. Each context reserves its requested receive buffer. If the pool cannot fit another buffer, creation returns `0x80410809` before claiming the port or ID. Deleting a context returns its reservation. Termination releases the heap, including when `sceNetTerm` closes matching implicitly. Pool queries report the high-water mark and free space for these allocations.

The pinned-reference inventory now lists 539 pairs across 103 libraries. Four entries record partial behavior in existing matching exports.

## Verification

- The three new guest regressions initially returned success on an allocation larger than all guest RAM. The focused suite now passes 12 of 12. It checks idle statistics, exhaustion, the next context ID after failure, release and reuse, and both termination entry points.
- A synthetic PSP ELF ran the matching imports through the headless loader and checked total free RAM, buffer exhaustion, reuse and peak usage on JavaScript JIT, interpreter and Wasm. A separate save-state probe restored an existing context and verified it could free both the buffer and the pool on all three engines.
- The build, 1,522 unit tests and 14 server tests passed. The captured `net/adhoc/matching`, `net/adhoc/limits`, `net/adhoc/term`, `net/adhoc/pair/matching` and `net/adhoc/pair/matchingaccept` cases passed on all three engines.
- The European Bomberman disc shared its 7,937,696-byte demo in Chromium with WebGPU and Wasm over the local signaling relay. The second player found it without a code, and both progress bars reached 100%. The disc and the demo each reserved a 4,096-byte receive buffer from a 262,112-byte usable pool in the shared lobby. Both later released the matching pool, entered the same Standard battle, and showed the receiving player's movement.
- After rebasing onto the Wasm artifact persistence change, the build, full unit and server suites, and the three Wasm matching and paired captures passed again. The new artifact write and retention checks passed in Chromium and the cached WebKit build.

## Remaining risks

Exact PSP heap overhead for other matching data and buffer alignment remains unverified. The accounting covers receive-buffer allocations. Callback and packet storage still use their existing paths. Older snapshots that only recorded pool capacity keep that representation until matching is reinitialized.

## Execution metadata

- Date — 2026-12-30
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
