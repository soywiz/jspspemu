# Copy ranges and duplicate PSP network buffer chains

## Problem

The interface libraries could copy payload bytes into a caller buffer, but they lacked the exports that create a new chain from a packet range. Drivers use these operations to share an external payload or to make a copy with independent storage.

## Change

`sceNetMCopym` copies inline fragments and links external fragments into the existing ownership ring. `sceNetMDup` allocates independent 2,048-byte clusters for external payloads and falls back to inline fragments if the pool cannot supply a cluster. Both exports retain packet metadata when copying from offset zero, move the auxiliary chain to the new packet header, and accept the firmware sentinel for copying through the end of the chain. Allocation failure releases any partial copy through the existing guest callback path.

## Investigation notes

The native shallow copy leaves the packet header flag on the source while transferring its auxiliary pointer to the copy. A deep copy that cannot reserve a cluster still copies the slice into inline fragments. The original helper asserts on an invalid range. The HLE returns a null pointer and reclaims a partial copy in that case.

## Verification

- The new guest regression failed on the missing `sceNetMCopym` NID on JIT, interpreter and Wasm before the change. It now verifies copying across fragment boundaries, shared mutation, independent storage, low-memory inline fallback and release of a partial output.
- The original `ifhandle.prx` from the local Ridge Racer disc and HLE agreed in 128 deterministic copy cases per engine. Separate checks exercised transferred auxiliary ownership, last-owner callbacks, a payload requiring two external clusters, and rollback after the first output fragment.
- The original `pspnet.prx` queue drain consumed two packets produced by the new HLE exports. It reclaimed all 3,136 bytes still owned by their chains on each CPU backend. A complete multiplayer session remains unverified.
- The production build, 1,634 unit tests and 14 local server tests passed. Eight PSP cases covering variable pools, semaphores, callbacks, offline Inet and Ad Hoc passed on each CPU backend.
- The pinned reference audit lists 576 pending library/NID pairs and zero unregistered. Four new partial rows track the two operations in both libraries. Hardware interrupt callbacks during rollback remain unsupported.

## Execution metadata

- Date `2026-12-30`
- Provider `OpenAI`
- Model `Unavailable (not exposed by runtime)`
