# Kernel thread-local storage

## Change

- Added the separate 16-slot kernel TLS allocator. An allocation gives each thread one stable, zero-filled block. The destructor is called with the registered global pointer and argument while the block is still available, then deletion releases the block.
- Restored allocation and caller-relative lookup from Jpcsp `00ac4d6`, plus allocator release and explicit-thread lookup. The model uses lookup-only mode 0 and allocation mode 1 and refuses to release a slot with live blocks. PSP hardware verification of these two edge behaviors is still pending. [PSPSDK kernel thread API](https://pspdev.github.io/pspsdk/group__ThreadmanKern.html)
- The save-state graph records slots and per-thread allocations. The test fixture now assigns different guest import addresses to CPU states that share a memory context, avoiding stale JIT stubs when a second thread makes imports.

## Verification

- Both guest-stub tests failed on the missing allocator and passed after the change. They verify per-thread data, stable addresses, destructor registers, and allocator reuse. A persistent save decoded in a fresh runtime preserved the allocation and contents.
- Build, 785 Node tests, 12 server tests and seven paired PSP TLS and thread lifecycle fixtures passed. The pinned catalog contains user TLS and kernel partition tests. The new kernel allocator imports were exercised through the MIPS test fixture.
- The reference audit reports 755 missing candidates. Two additional KTLS NIDs have behavior even though Jpcsp marks them unimplemented.

## Execution metadata

- Date: 2026-12-27
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
