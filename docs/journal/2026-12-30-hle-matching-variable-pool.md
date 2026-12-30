# Use the PSP variable pool for Ad Hoc Matching contexts

## Problem

The matching heap counted the receive buffer alone. A game could create a context when the firmware would run out of memory, and the reported high-water mark omitted the context record, allocation headers and alignment.

## Change

Matching now creates the guest variable pool named `SceNetAdhocMatchingMemoryPool`. Each context reserves its 112-byte record and its receive buffer as separate variable-pool allocations. On the PSP allocator the context costs 120 bytes, and the receive request takes the eight-byte-aligned payload plus an eight-byte header.

The context ID advances before these allocations. If the receive buffer fails, the context record is released, the port remains free and the temporary allocation can still raise the high-water mark. The firmware retains the peak and next context ID across Term and Init. A previous save state's direct partition can still release its stored reservations. The inventory lists 561 pending pairs and zero unregistered exports.

## Verification

- The original Ridge Racer `pspnet_adhoc_matching.prx` and HLE agreed on interpreter, JavaScript and Wasm. Matching results included invalid, tiny and rounded pool sizes, two live contexts, an exhausted receive allocation, the next context ID and the retained peak across Term and Init. The original PRX did not export the public pool statistics call, so the probe read the original variable pool through its real kernel status syscall.
- Metal Slug XX booted its European disc on all three engines. Calling its existing Create and Delete imports for a 4,096-byte receive buffer charged 4,224 bytes and returned the pool to 65,504 free bytes. The probe did not start a multiplayer match.
- The guest regression failed on the prior implementation. It now verifies the pool name, allocation and rollback at the boundary, a save and restore with a live context, and cleanup through both matching and parent network termination.
- Build, 1,652 unit tests and 14 server tests passed. Eight PSP cases covering variable pools, matching limits, teardown and paired matching passed on each CPU backend.

Message and callback storage still use their existing paths. The audited peak and statistics functions retain partial status for those allocations.

## Execution metadata

- Date 2026-12-30
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
