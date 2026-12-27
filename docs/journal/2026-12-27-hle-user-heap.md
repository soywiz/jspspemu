# User heap allocation exports

## Change

- Ported nine `sceHeap` NIDs for creation, allocation with optional alignment, reallocation, free space, membership, freeing and deletion. The heap reserves the header and per-block overhead used by the reference allocator and uses the current user memory partition.
- Added bounded partition resizing for in-place reallocations. If a replacement cannot be allocated, the original address, data and allocation remain valid. The heap type is registered for persisted emulator state.

## Verification

- Guest syscall tests failed before the port on a missing create-heap NID. They passed on both backends afterward, exercising all nine NIDs, including failed growth, relocation with data preserved, in-place shrink, and heap reuse.
- `sysmem/kernel/heap`, `sysmem/kernel/heapgrow`, and `sysmem/memblock` passed on the JIT and interpreter. Those fixtures exercise the adjacent current kernel allocator and block metadata. The new tests exercise `sceHeap` itself.
- Build and the 720-test Node unit bundle passed. The pinned references report 953 unregistered candidates. The two recovered reallocations perform real allocations and data movement beyond PPSSPP's placeholder bodies. `sceHeapGetMallinfo` (`2A0C2009`) remains unregistered because PPSSPP's handler only logs `UNIMPL` and returns zero.

## Remaining risks

The exact firmware return behavior for zero-size reallocation, extension attributes, and heap metadata layout is unverified. The available PSP fixtures cover kernel heaps rather than the user heap library.

## Execution metadata

- Date: 2026-12-27
- Provider: OpenAI
- Exact model: Unavailable (not exposed by runtime)
