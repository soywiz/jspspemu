# Implement SystemCtrl thread, cache, heap and LZ4 utilities

## Changes

- Implemented the kernel thread lookup and added `sctrlFlushCache` to both SystemCtrl libraries. The cache call invalidates code and writes back and invalidates data, as in the ARK implementation.
- Implemented `oe_malloc` against the emulated kernel partition. `oe_free` shares the tracked allocations with `SysclibForUser`, accepting both kernel and user allocations and their address aliases.
- Implemented `LZ4_decompress_fast` with the raw-block format and the pinned PPSSPP input-cursor return convention. It bounds guest buffers and publishes the decompressed bytes only after a complete block succeeds.

## Verification

- Both guest modes initially failed at the missing thread lookup and LZ4 imports. A host-created fixture thread has no guest UID, so the verified test creates and deletes the target through the PSP thread syscalls. It also checks both cache invalidations, ownership and recovery of kernel and user memory, overlapping LZ4 matches, extended literal lengths, and invalid input handling.
- The build, 952 unit tests, and 12 local server tests passed. `cpu/icache/icache`, `threads/threads/threadmanidlist`, and `sysmem/kernel/heap` passed on the JIT and interpreter. Those captures use the regular PSP APIs. The guest unit fixture invokes SystemCtrl directly. A physical custom firmware image and ZSO boot were unavailable for direct verification.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
