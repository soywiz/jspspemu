# Kernel memory queries and firmware aliases

## Change

- Ported 21 missing `SysMemForKernel` candidate NIDs and added the RAM-size query, `6D9E2DD6`. The kernel imports use main's allocation UIDs and partitions. Memory-block info reports the requested size and block address, and failed resizes leave the allocation intact. Older state without allocation metadata falls back to the size and partition inferred from the existing allocation.
- Added guest memory copies and byte and word fills. Model reporting follows the configured 32 MiB or 64 MiB memory profile. SDK and devkit queries share the current user-library values. The heap entry points verified by PSP autotests retain the current kernel allocator.

## Verification

- Four guest syscall tests failed on missing imports before the change and passed on both backends afterward. They cover all new NIDs, sharing of partition metadata, resize failure and success, address lookups, firmware aliases, and overlapping copies.
- The five PSP fixtures `sysmem/kernel/heap`, `sysmem/kernel/heapgrow`, `sysmem/memblock`, `sysmem/querymeminfo`, and `sysmem/kernel/partitions` passed on the JavaScript JIT and interpreter. Build and the 724-test Node unit bundle passed.
- The pinned audit reports 932 unregistered candidates. Jpcsp marks `sceKernelSysMemRealMemorySize` as unimplemented even though its body returns the configured RAM size. JSPspEmu's result is checked against its actual memory instance and the NID is outside the candidate count.

## Remaining risks

The hardware profile exposes the generation implied by RAM size. Exact model identity for variants with the same memory size, kernel structure fields that the reference leaves zero, and word-fill edge cases outside the synthetic tests require PSP evidence.

## Execution metadata

- Date: 2026-12-27
- Provider: OpenAI
- Exact model: Unavailable (not exposed by runtime)
