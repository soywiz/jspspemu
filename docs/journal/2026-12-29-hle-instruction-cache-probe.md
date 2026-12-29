# Report Allegrex instruction-cache residency

## Problem

`sceKernelIcacheProbe` at `0x4FD31C9D` was registered as unimplemented. Jpcsp reported a fixed hit and PPSSPP left the handler null. The PSP SDK specifies a hit or miss, and hardware measurements describe a 16 KiB, two-way instruction cache with 64-byte lines and LRU replacement. Firmware catalogs list both the user and kernel exports. [PSP SDK](https://pspdev.github.io/pspsdk/psputilsforkernel_8h.html) · [Hardware cache measurements](https://www.ppsspp.org/docs/psp-hardware/cpu/caches/) · [User library](https://pspdev.github.io/psplibdoc/modules/sysmem.prx_UtilsForUser.html) · [Kernel library](https://pspdev.github.io/psplibdoc/modules/sysmem.prx_UtilsForKernel.html)

## Change

The probe reads Allegrex cache tags without touching their replacement order. The three CPU backends record actual guest instruction fetches. Uncached execution bypasses the tag model, and speculative decoding and compilation leave it alone. Explicit CACHE fills, locks, hit and index invalidation, and HLE invalidation update the tag model. The same saved memory prefix holds these tags and the existing data cache tags.

Loading an import that exposes the probe enables fetch observation before the guest starts, so ordinary titles keep their existing generated instruction bodies. The model covers residency. Cached instruction payloads, line-fill cycle costs, the exact index-unlock behavior and direct probe results on a physical PSP remain open. The probe also cannot report instruction fetches that occurred before a guest first resolved the diagnostic import. Both exports remain partial.

The audit has 466 pending pairs in 101 libraries, with 296 explicitly unimplemented, 170 partial and zero unregistered candidates. The kernel library adds one pending row because the pinned reference tables only included the user library for this NID.

## Verification

- Against the earlier code, the guest regression received the unresolved import error in dynarec, interpreter, and Wasm. On the changed code it verifies both exports, misses after speculative compilation and uncached calls, cross-line execution, eviction order, locking and invalidation. The Wasm fixture checks that the worker compiler receives the observation setting and that an observed entry actually runs compiled.
- The first Wasm check fell back to interpreting because a pending device timer left a negative dispatch budget. Servicing due guest timers before the fixture executes let the actual compiled entry run. The same probe now passes through the normal Node CLI on all three engines with a standalone Allegrex ELF.
- The JavaScript and Wasm compilers emitted identical code for a representative loop without instruction-fetch observation before and after the change. The compiler worker includes the observation setting in its Wasm artifact key.
- The capture set `cpu/icache/icache`, `cpu/lsu/cacheop`, `misc/dcache` and `dmac/dmactest` passed on all three CPU engines. The interpreter and Wasm ran through the project test commands.
- After incorporating the Wasm artifact versioning change at `53667e7d`, the build and all 1,421 emulator tests and 14 serving checks passed.

## Execution metadata

- Date — 2026-12-29
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
