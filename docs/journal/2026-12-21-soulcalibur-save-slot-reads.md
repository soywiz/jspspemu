# Soulcalibur and the cost of creating a save slot

## Problem

The first state save in Soulcalibur Broken Destiny (ULJS00202) read 16 unrelated states from IndexedDB. An instrumented second slot read 17 states totaling 559,138,671 bytes. The time between the first and last successful read was 422 ms. The UI took 809 ms from the save request to marking the slot saved.

## Investigation and change

Checking available slots already uses database keys. The extra reads came from allocating a FAT short name for a new file. Directory enumeration fetched every record, including its full byte array. Computing the alias solely from the current order of file names would renumber aliases after a deletion.

Share the FAT formatter between lookup and allocation. For suffixes ~1 through ~9, only siblings with the same cleaned stem and extension can generate a conflicting alias. Reserve literal short names and names from the same atomic batch. Load the saved aliases of possible matches only. Use full directory assignment for matching legacy entries without aliases and once the suffix needs more digits, when shorter stems can collide. No change to the database format.

## Verification

A new test initially read all three siblings including an unrelated stem and an unrelated extension. It now reads just the matching file. Additional tests cover collisions at ~10 across two different stems, a literal short name, a legacy entry and a batch of replacements.

In Chrome I loaded slot 2 and created slot 3 from the same mode menu. Only the two existing Soulcalibur files were read, totaling 56,079,205 bytes. The UI took 307 ms and loading slot 3 returned to the menu. These are individual samples. A group of names with a common prefix can still require large reads.

The game also created a 347 KB profile on a fresh game and reloaded it from the Memory Stick on a cold launch. Quick Match with Dampierre and Castor presented 306 frames in 5.10 seconds at 4×. I checked movement, attacks, combat audio and restoring the fight from slot 1. This supports an in-game classification. Ad hoc networking and the other game modes remain unverified.

The build, 470 unit cases, two player checks, 14 PSP I/O cases and 19 PSP savedata cases passed.

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
