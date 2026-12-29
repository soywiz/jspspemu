# Probe Allegrex L1 data cache ranges

## Problem

The utility libraries could probe an individual cache line through the legacy imports. The range imports and the L1 point-probe names did not resolve. The firmware aligns both range boundaries to cache lines and examines valid tags in set and way order. An out-of-range tag returns zero immediately, an in-range dirty tag returns two, and a completed scan returns one. A zero-byte probe returns zero without scanning. [uOFW firmware scan](https://github.com/uofw/uofw/blob/master/src/kd/sysmem/start.S#L1048)

## Change

Both utility libraries use the resident guest virtual tags and the firmware's 32-bit range comparison. The scan leaves the tags, dirty bits and replacement state intact. The legacy range NID uses that L1 scan. The L1 point NIDs share the existing data and instruction tag probes, including instruction cache observation for guest imports. The eight exports are recorded as partial. Data cache modeling covers main RAM and shares cache lines between cached aliases. L2 handling in the legacy range export, physical PSP behavior and timing remain unverified. [User exports](https://pspdev.github.io/psplibdoc/modules/sysmem.prx_UtilsForUser.html) · [Kernel exports](https://pspdev.github.io/psplibdoc/modules/sysmem.prx_UtilsForKernel.html)

## Verification

- The six new or extended engine cases fail at the previous revision on unresolved L1 imports. The fixed version passes all 42 focused utility tests. MIPS loads and stores verify empty and zero-size ranges, alignment, wraparound, virtual alias matching, clean and dirty results, early exits in both way orders, and replacement after a probe.
- A separate MIPS ELF resolves both utility namespaces through the regular Node entry point and verifies the range results in dynarec, interpreter and Wasm.
- The production build, all 1,432 unit tests and 14 serving checks passed. The captured `cpu/icache/icache`, `cpu/lsu/cacheop`, `misc/dcache` and `dmac/dmactest` cases passed in all three engines.

## Execution metadata

- Date — 2026-12-29
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
