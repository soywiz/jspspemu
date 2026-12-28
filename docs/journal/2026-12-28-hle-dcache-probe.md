# Report data cache residency through the PSP probe imports

## Problem

JSPspEmu tracked the PSP data cache's two ways for main RAM, but neither firmware library exposed the tags to guest software. Jpcsp returned a fixed hit and PPSSPP left the handler null. The PSP SDK defines a hit as `1` and a miss as `0`. [PSPSDK cache utilities](https://pspdev.github.io/pspsdk/psputilsforkernel_8h.html) · [Jpcsp UtilsForUser](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/HLE/modules/UtilsForUser.java)

## Change

`UtilsForUser` and `UtilsForKernel` now query the resident main RAM tag for `sceKernelDcacheProbe`. The lookup reads both ways without filling a line, changing replacement priority, or writing dirty data back. The `cache 0x1e` fill instruction uses the existing RAM cache path so a subsequent probe observes the line and its effect on replacement. [User export](https://pspdev.github.io/psplibdoc/modules/sysmem.prx_UtilsForUser.html) · [Kernel export](https://pspdev.github.io/psplibdoc/modules/utils.prx_UtilsForKernel.html) · [PSP cache instruction observations](https://www.ppsspp.org/docs/psp-hardware/cpu/caches/)

The audit keeps both exports partial because the current tag model covers main RAM. VRAM and scratchpad residency, cache lock behavior, cycle costs and a direct PSP capture of probe results remain unverified. Instruction-cache residency needs a separate model of guest fetches and eviction.

## Verification

- The guest regression originally failed at the missing export in both JavaScript engines. During verification, the first kernel lookup appeared to miss because the fixture wrote its import stub into the same set. Moving the test data to its own set removed that interference. Both engines now verify misses, uncached loads and fills, residency across a guest alias, eviction, writeback, invalidation and disabled cache mode.
- A MIPS ELF resolved the user and kernel imports through the usual headless loader. JavaScript JIT, interpreter and Wasm all verified replacement order, the visibility of dirty data through the uncached mirror, writeback and line removal after invalidation. An instrumented replay confirmed that both guest prefetch instructions ran from compiled Wasm regions.
- The build, 1,178 unit tests and 12 serving tests passed. Four PSP captures covering cache maintenance, cache instructions, instruction cache invalidation and DMA passed in each backend. The interpreter used the project `test_interpreted` command.
- After incorporating the concurrent Wasm VFPU change at `f34a76df`, the published `dec0e5d8` passed the same build, unit and serving checks. The ELF and the four captures passed again in all three backends.
- A portable save made by `6fea9be1` retained a clean and a dirty line. Each current backend probed both restored tags, found an unrelated line absent, and preserved the old backing bytes until an explicit writeback.
- The six full JIT shards on the initial cache build passed 810 of 811 cases. `threads/scheduling/callcosts` reproduced the earlier lower-priority CPU share mismatch during the second mono ATRAC decode. The same fixture passed on an isolated rerun from `dec0e5d8`. [Earlier timing comparison](2026-12-28-hle-np-profile-lifecycle.md)
- The audit records 365 unregistered pairs, eight local placeholders and 39 partial implementations. The kernel-library alias adds one row to the reviewed pending total of 412. The user import moved from unregistered to partial.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
