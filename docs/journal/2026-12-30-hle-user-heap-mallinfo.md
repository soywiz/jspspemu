# Report user heap statistics and grow opted-in heaps

## Problem

`sceHeapGetMallinfo` was an unimplemented import. A game could allocate from the emulated heap but could not query its statistics. Heap creation also ignored the automatic extension flag.

## Change

Write the ten-word record from the heap's actual regions, allocation count and free space. Count failed allocation attempts as observed in the original library. Apply its eight-byte allocation granularity and use the full rounded reservation. A heap created with the extension flag allocates another region when the existing regions are full, and returns that region to the partition when it becomes empty. Older states keep their original arena boundaries and recover the allocation count from their live blocks when no counter was saved.

Use the loaded `sceHeap` export to identify the library version for the heap header. The early libraries in the test set use a 96-byte header and the later libraries use 128 bytes. When an original library has created a heap internally, use that library's statistics export for its own handle.

PPSSPP and Jpcsp leave the statistics buffer untouched. The reference for the guest record and allocator accounting was the original `libheap.prx` bundled with the local games. [PPSSPP heap implementation](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/sceHeap.cpp#L116) · [Jpcsp heap implementation](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/HLE/modules/sceHeap.java#L148)

## Verification

- The new guest regression fails on the unresolved import on interpreter, JavaScript JIT and Wasm before the change. It now checks the output boundary, allocation rounding, failed attempts, invalid arguments and extension release.
- Compared 16 samples in each of six original libraries from Test Drive Unlimited, Ghost Recon: Predator, Bomberman, Metal Gear Solid: Peace Walker, Echochrome and Sonic Rivals 2. All three CPU backends matched both when the emulator owned the heap and when the original library owned it and the query entered through HLE. The samples include both header sizes, aligned blocks, extension, reclamation and a freed handle.
- A persistent save slot restored a heap with a live extension, its contents and its statistics. Freeing the restored allocation returned the extension to the user partition.
- The web build, 1,694 unit tests and 14 server tests passed. Six SysMem PSP autotest cases passed on each CPU backend, including the kernel heap and heap-growth captures.
- The pinned inventory records 561 pending pairs and zero unregistered pairs. The tested game libraries establish the record ABI. Heap placement under arbitrary fragmentation and versions between the captured revisions remain unverified.

## Execution metadata

- Date 2026-12-30
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
