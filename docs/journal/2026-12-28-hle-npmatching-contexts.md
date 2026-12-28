# Allocate NP Matching2 contexts from the guest pool

## Problem

The Matching2 pool could be reserved and released, but titles could not create or destroy its contexts. PPSSPP writes a fixed ID during creation. Jpcsp assigns IDs 1 through 7 but leaves the guest pool statistics empty. [Pinned PPSSPP implementation](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/sceNp2.cpp) · [Pinned Jpcsp implementation](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/HLE/modules/sceNpMatching2.java)

## Change

The guest can allocate up to seven live contexts. Creation validates the communication ID, passphrase and 16-bit output buffers before changing the pool. Each context occupies a 68-byte slot, following the allocation size noted in PPSSPP. Destruction frees the specific slot and makes its ID reusable. Pool statistics report free capacity and peak usage, including after a portable restore. Termination releases the enclosing pool and resets the IDs and peak.

Creation remains partial in the audit. Room discovery, credential use and remote sessions still require a matching service. Physical PSP measurements of the allocation footprint and error precedence were unavailable. The context errors use the pinned PPSSPP definitions.

## Verification

- The guest regression originally failed at the missing create export in both JavaScript engines. It now covers the seven IDs, pool exhaustion before the ID limit, the output word's unchanged upper half, validation failures, reuse and termination. A portable-state test restores a live allocation and its peak while reusing a freed context ID.
- A MIPS ELF resolved the Matching2 imports through the normal headless loader and verified the context and pool limits, allocation and destruction on JavaScript JIT, interpreter and Wasm.
- The production build, 1,174 unit tests and 12 serving tests passed. Four PSP captures covering NP ticket parsing, APCTL initialization, ad hoc matching and HTTP IDs passed on each of the three engines. Those captures exercise neighboring PSP libraries. The Matching2 behavior itself was checked by the new guest regression and ELF.
- After incorporating the concurrent Wasm VFPU change at `f2a86aeb`, the published `33e8f14b` passed the production build, 1,176 unit tests and 12 serving tests. The ELF and the four PSP captures passed again on each engine.
- A save from an isolated archive of `8e269386` contained an initialized Matching2 pool from before contexts existed. Restoring it over a running instance with a live context cleared that context and restored the old pool's exact capacity. The guest then allocated ID 1 from the restored pool.
- The six full JIT shards on the initial Matching2 build passed 810 of 811 cases. `threads/scheduling/callcosts` reproduced the earlier lower-priority CPU share mismatch during the second mono ATRAC decode. The same fixture passed on an isolated rerun from the published build. [Earlier timing comparison](2026-12-28-hle-np-profile-lifecycle.md)
- The pinned audit reports 411 pending pairs with 366 unregistered entries, eight local placeholders and 37 partial implementations.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
