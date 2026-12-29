# Implement ATRAC entry initialization and EDRAM release

## Problem

The pinned references return success from the ATRAC entry functions without changing the pool or the EDRAM allocation. The firmware starts with two ATRAC3 and two ATRAC3plus slots and obtains a shared `0x19000`-byte workspace through Audiocodec. The entry returns one if setup fails. Shutdown returns the workspace and leaves the slot records alone. [uOFW ATRAC module](https://github.com/uofw/uofw/blob/master/src/kd/libatrac3plus/libatrac3plus.c) · [Firmware exports](https://github.com/uofw/uofw/blob/master/src/kd/libatrac3plus/exports.exp)

## Change

Register `sceAtracStartEntry` and `sceAtracEndEntry` in `sceAtrac3plus` and expose their shared behavior through the existing `sceATRAC3plus_Library` compatibility alias. Explicit entry setup and reinitialization use the same bounded and aligned EDRAM allocator as `sceAudiocodecGetEDRAM`. Busy or exhausted starts leave the active allocations intact. Entry shutdown, reinitialization to zero slots and utility unload return the workspace to that allocator. Implicit startup keeps the existing default slot configuration. The workspace is tracked after an explicit entry or reinitialization call.

The new startup and shutdown waits follow the existing ATRAC and Audiocodec delay models. Exact physical startup timing and a firmware boot that starts the module implicitly remain unverified.

## Verification

- The regression failed before implementation on the missing entry import. JavaScript dynarec, interpreter and Wasm now verify the fixed slot layout, shared memory pressure, rollback on failure, active-ID protection, both aliases, utility unload, and restoration of the reserved block after a save.
- A MIPS ELF opened in the normal headless loader reserved Audiocodec memory, observed a failed entry under pressure, then started the module after releasing the competing block. After ATRAC shutdown, the same large allocation returned to its original address. The program completed on all three CPU backends.
- Portable snapshots from before and after the change restored on each backend. The older snapshot retained its Audiocodec allocation. The new snapshot retained the ATRAC workspace and released it through the compatibility import after restore.
- The production build, 1,318 unit tests and 12 serving tests passed. Nine captured PSP tests passed on each backend, covering ATRAC IDs, stream decoding, SAS, Audiocodec and interrupt delays. The synthetic ELF and guest regression call the lifecycle NIDs directly.
- The pinned audit reports 431 pending pairs, comprising 328 unregistered pairs, three local placeholders and 100 partial implementations. Two firmware exports and their two compatibility aliases leave the pending list.

## Execution metadata

- Date — 2026-12-29
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
