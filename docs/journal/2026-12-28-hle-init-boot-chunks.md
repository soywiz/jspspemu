# Expose boot chunks and PARAM.SFO to the kernel

## Change

`InitForKernel` now implements the firmware's sixteen chunk slots, with signed UIDs, the empty value `-1`, and bounds errors. Releasing a slot clears the entry and preserves the allocation for its owner. Normal boot allocates the fallback VSH parameter block in slot 0. PBP and UMD boot copy their original `PARAM.SFO` bytes into a kernel memory block registered in slot 4. `sceKernelInitParamSfo` returns the boot address and optional byte count, and the suspend payload uses that same record. [uOFW chunk registry](https://github.com/uofw/uofw/blob/master/src/kd/modulemgr/chunk.c) · [uOFW boot initialization](https://github.com/uofw/uofw/blob/master/src/kd/init/init.c) · [uOFW parameter query and exports](https://github.com/uofw/uofw/tree/master/src/kd/modulemgr)

The audit now has 423 reviewed pending pairs. `sceKernelGetChunk` resolves against the pinned references. The registration, release, and SFO exports add working firmware behavior beyond the comparison's candidate count. The PSP Go boot query and additional firmware resume information remain pending.

## Verification

- The regression failed first at the missing `sceKernelGetChunk` export. The JIT and interpreter fixtures now use the public loader to boot a PBP, the bundled cube UMD image, and a standalone PRX. With the data cache enabled, guest imports validate the slot bounds, UID replacement and release, memory-block addresses, and every SFO byte. A registered MIPS suspend query reads the same SFO pointer and byte count from its payload.
- Saving and restoring a PBP after changing its chunk table restores the slot 4 UID and SFO pointer.
- An oversized `PARAM.SFO` exercises kernel allocation failure. The ELF still boots with the parsed title and an empty SFO chunk. A following standalone boot starts with a fresh registry.
- Build, 1081 unit tests, and 12 server tests passed. `modules/loadexec/loader`, `sysmem/freesize`, `sysmem/memblock`, `sysmem/kernel/heap`, `power/power`, and `power/volatile/lock` passed on the interpreter and Wasm.
- All six full JIT integration shards passed for a total of 808 tests.
- Chromium with WebGPU booted the bundled cube ISO in main-thread, render-worker, and split-worker modes. The rendered frame remained fixed during suspension and advanced after wake in all three modes.
- The boot fixtures run guest code through the emulator. A physical PSP capture of the SFO suspend payload remains pending.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Model: gpt-6.2-sol
