# Avoid reading saved games to choose FAT short names

## Problem

After filling four Burnout Dominator slots, choosing the name for slot 5 took 5,761 ms in the running emulator worker. The test stick had 181 records including 56 save states. The six-character prefix shortcut used for Soulcalibur ran out of single-digit suffixes. The fallback read 74 records totaling 2,324,829,449 bytes, including some twice, just to allocate `ULES0~22.STA`.

## Investigation and change

Added an IndexedDB index over `value.shortName` in version 2 of the existing database. The upgrade keeps the original object store. The index tracks replacements and deletes within the existing transaction. A previous tab can finish its last write. If it stays open for three seconds after blocking the upgrade, opening fails with instructions to close old tabs and reload.

A first version scanned the index with a key cursor. It avoided all payload reads but took 6,445 ms. A repeat took 6,356 and 6,369 ms in the emulator worker, compared with 1.7 ms on the page. A callback per key was expensive while running a 30 FPS game. The final implementation queues all candidate key queries in one transaction. Each sibling or pending creation can occupy at most one candidate. A lookup by alias queries just that candidate. An unfiltered key request detects old records that still need directory-order assignment. Matches are scoped to the requested directory.

## Verification

- Regression checks initially reported 1 and 31 reads in the in-memory implementation and 20 in a synthetic v1 Chrome database. Verified zero existing payload reads during allocation, one targeted read via an alias, shared stems past `~9`, literal and batched reservations, renaming and duplicate aliases across directories.
- `test/storageAliases.browser.ts` upgrades a temporary Chrome database containing ten states. It checks contents, existing assignments, deletion and reuse. A delayed close reproduced an immediate blocked-upgrade error before adding the grace period. Chrome also passed a deliberately blocked upgrade, reopening at v1 and retrying with an 80 ms delay before closing the old connection.
- With both workers running at 4×, the same allocation took 79 ms and chose `ULES0~22.STA` with zero file reads. The full save through the player took 824 ms. Reloaded the unmodified player, saw all five slots, loaded slot 5, resumed and drove at 189 km/h. The old slot 2 also resumed. Confirmed the live index mapped the expected alias to slot 5. On a fresh boot the game loaded its original 82 KB profile through the native PSP dialog and returned to World Tour.
- The player built and 494 unit tests, two server tests and 33 PSP I/O and savedata cases passed.

## Limits

Building the index has a one-time cost. Older builds explicitly requesting schema version 1 cannot open a stick after upgrade. Enumerating all file metadata and assigning missing legacy aliases may still read file contents. Stored PSP data and emulator state formats are unchanged.

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
