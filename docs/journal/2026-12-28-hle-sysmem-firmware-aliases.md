# SysMem aliases across PSP firmware releases

## Change

- Added the verified `SysMemForKernel` aliases for returning an allocated block's base address, filling guest memory, and reading the application's compiled SDK version. These aliases use the existing handlers, including the live memory block IDs and firmware metadata shared with user imports.
- The [firmware export table](https://pspdev.github.io/psplibdoc/modules/sysmem.prx_SysMemForKernel.html) confirms eight additional NIDs per handler. It also shows early firmware using the same numeric NIDs in both libraries, so the existing user imports continue to resolve independently.

## Verification

- Four guest syscall cases failed on missing imports before the change. The extended regressions exercise every alias on the JIT and interpreter, including a freed memory block and distinct fill values.
- Build, 805 Node tests, 12 server tests, four PSP memory fixtures on the JIT and two PSP memory fixtures on the interpreter passed.
- Ten pairs from the pinned audit now resolve. The audit reports 726 unresolved candidates. The other fourteen aliases are present in the firmware table and fall outside those source inventories.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
