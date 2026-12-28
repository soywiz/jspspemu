# Share the NP environment string through SysMem

## Changes

- The `sceKernelGetNpEnv` user import and kernel aliases read one runtime setting with the retail default `np`. The kernel setter accepts at most eight input bytes. The getter writes a nine-byte, NUL-terminated record after checking the PSP memory range. The selected NIDs follow the firmware catalog. This setting is local to the emulated firmware. [User exports](https://pspdev.github.io/psplibdoc/modules/sysmem.prx_SysMemUserForUser.html) · [Kernel exports](https://pspdev.github.io/psplibdoc/modules/sysmem.prx_SysMemForKernel.html) · [Jpcsp setting](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/HLE/modules/SysMemForKernel.java)
- The separate `D8DE5C1E` export remains an unresolved placeholder. Both references return zero and leave its operation unidentified.

## Verification

- Both guest modes first failed at the missing user import. The regression now checks the default, kernel writes across NID generations, shared readback, invalid pointers, a full eight-byte value, and the byte beyond the record.
- The build, 990 unit tests, and 12 local server tests passed. `sysmem/sysmem`, `sysmem/kernel/partitions`, and `net/npauth/ticketparam` passed on the JIT and interpreter. Those captures use adjacent memory and NP APIs. The guest regression checks the new environment imports directly.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
