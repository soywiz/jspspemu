# Allocate and manage inline PSP network buffers

## Problem

The network stack could forward and trim packet fragments supplied by guest code. The firmware exports that allocate the fragments, add a prefix, concatenate chains and release a single fragment were missing.

## Change

`sceNetMGet`, `sceNetMGetclr` and `sceNetMGethdr` allocate 256-byte buffers in the existing network pool. The variants initialize the fields written by the original driver and preserve the caller-owned length. The cleared variant zeroes the inline payload. Both PSP interface libraries expose the same functions.

`sceNetMPrepend` allocates an aligned prefix, transfers the original packet header and releases the input if the allocation fails. `sceNetMCat` coalesces fragments into inline storage where they fit and links the remaining suffix. `sceNetMFree` returns the next fragment after releasing one buffer. Both release APIs reclaim the auxiliary inline queue on a packet header. External storage callbacks and auxiliary chains nested inside other auxiliary chains remain pending.

## Verification

- The guest regression failed on the missing `sceNetMGet` export on all three CPU backends before the change. The same test now checks dirty-block reuse, buffer layout, zeroed payload, exhaustion, distinct packet and fragment links, and returned pool space.
- The original `ifhandle.prx` from the local Ridge Racer disc and the HLE agreed on all recorded values on JIT, interpreter and Wasm. The comparison covered allocation before initialization, dirty-block contents, the auxiliary link transfer, the strict inline capacity check in concatenation, and input release when prepend runs out of memory.
- The original `pspnet.prx` queue drain processed two packets made with the new HLE allocation exports. It cleared the queue and returned all 1,024 allocated bytes on each CPU backend. An in-game race and physical network timing remain unverified.
- The production build passed, along with 1,622 unit tests, 14 server tests and seven PSP autotests on each CPU backend. The PSP cases covered variable pools, event flags, semaphores, offline Inet and Ad Hoc packets.
- The reference audit lists 570 pending library/NID pairs and zero unregistered. Six pending rows now track partial concatenation, prepend and single-fragment release across both libraries. The pinned references annotated these entries as unimplemented, which left these variants outside the previous pending total.

## Execution metadata

- Date `2026-12-30`
- Provider `OpenAI`
- Model `Unavailable (not exposed by runtime)`
