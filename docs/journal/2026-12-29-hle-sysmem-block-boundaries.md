# Split, join and size-lock PSP memory blocks

## Problem

`sceKernelLoadModuleToBlock` needs the SysMem operation that cuts a caller-owned allocation after relocation. JSPspEmu could resize tracked blocks but could not give each piece a live UID. Jpcsp has a low-end split helper for its module loader, and its standalone split handler is a stub. The uOFW routines show the behavior of splitting, joining and locking blocks. [Jpcsp split helper](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/HLE/modules/SysMemUserForUser.java#L432) · [uOFW block operations](https://github.com/uofw/uofw/blob/master/src/kd/sysmem/memory.c#L203) · [uOFW module relocation](https://github.com/uofw/uofw/blob/master/src/kd/modulemgr/modulemgr.c#L1076)

## Change

The split rounds the retained extent up to 256 bytes. The original UID keeps that extent at the low or high end, and the rest gets a new UID. A join requires ascending, adjacent blocks in the same partition with matching allocation attributes. It retires both UIDs and gives the combined extent a new UID. Neither operation copies the bytes. A size lock blocks changing the allocation boundaries and still permits freeing the block. The three operations register nine firmware NIDs each. [Firmware NID families](https://pspdev.github.io/psplibdoc/modules/sysmem.prx_SysMemForKernel.html)

The retail model rejects a zero-byte cut. Development hardware guard segments are outside the current model, and the PSP return values for a zero-byte cut are unverified. Older snapshots infer allocation attributes from their parent arena when the field is absent. The loader still needs its device permission ioctl and in-place PRX placement before it can call the split routine.

The cross-reference audit has 492 pending pairs in 101 libraries, with 296 explicit unimplemented registrations, 196 partial exports and zero unregistered candidates. The 18 new pending rows are the split and join aliases. The nine size-lock aliases have verified local behavior.

## Verification

- The earlier guest test fails on the unresolved `SysMemForKernel/0x915EF4AC` import in dynarec and interpreter. The updated guest checks all 27 aliases, both cut directions, UID removal, name and partition metadata, the untouched RAM words, locked and stale UIDs, and error results for reversed joins and mismatched block attributes.
- The first full run reached the wrong-UID test and failed because the lightweight fixture has no thread manager for creating a semaphore. The fixture now reserves an ID of that type in the kernel registry and still tests rejection through the guest syscalls.
- A standalone MIPS ELF using the normal headless loader verifies high-end placement, preserved bytes, a fresh joined UID and the lock in dynarec, interpreter, and Wasm.
- A persistent save loaded into a fresh emulator preserves both split UIDs, the retained block address, RAM and the size lock. The build, 1,424 unit tests and 14 serving checks passed. The five captured PSP cases in `sysmem/kernel/partitions`, `sysmem/querymeminfo`, `sysmem/memblock`, `sysmem/partition`, and `sysmem/freesize` passed on all three engines.

## Execution metadata

- Date — 2026-12-29
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
