# Keep newly registered HLE libraries when restoring a game

## Problem

The post-intro Dante's Inferno slot from an earlier build loaded and the game advanced, but the CPU worker could no longer resolve `sceAdler`, `sceRtc_driver` or `scePower_driver`. The previously registered `sceGe_driver` still resolved. A test that checked only the loading message and the next frame missed this.

## Investigation and change

The [state decoder](../../src/emu/persistent_state.ts) already bound individual exports by NID. This protected methods in an initialized wrapper. Restoring the parent module manager still replaced its provider and alias tables with an older snapshot, losing entire libraries before the next PRX could import them.

Bind the two registry tables and their provider arrays to the current launch. Keep restoring guest modules, per-instance data and the syscall references used by the game. Check provider anchors against the current registration. Continue to reject missing referenced exports and incompatible types.

## Verification and limits

- [Regression](../../test/saveStateTest.ts) simulates saving without a library and alias, then restoring with both plus an extra provider in an existing library. Before the fix the lookup threw `Can't find module 'sceAdler'` (32/33). All 33 cases passed after the change, including rejection of an unknown export. Build, 620 unit tests and 11 server tests passed.
- Reopened the original Spanish game and quick-loaded the same persistent slot in Chrome. The [worker probes](2026-12-23-game-debugging-workflow.md) identified syscall 65 as `sceKernelReferSystemStatus` and the loop target as `0x08903bd0`. After the restore, Adler NID `0x9702EF11` resolved to `sceAdler32`. The RTC and power driver names each resolved to the same wrapper as their user library. A five-second sample gave 31.1 presentations/s at 4× and 3.93 seconds of guest time.
- The check covers additive registrations. Removing or reordering providers, changing saved instance layouts or deleting a referenced NID can still require a migration. No save format change was needed.

## Execution metadata

- Date — 2026-12-23
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
