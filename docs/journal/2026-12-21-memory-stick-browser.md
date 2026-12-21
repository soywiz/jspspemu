# Browse the local Memory Stick from Settings

## Problem

The launcher could load saves but offered no way to inspect the card or extract a state from the current browser profile.

## Change

The new Settings row opens the persistent ms0:/ directory tree. Open folders, download individual files with their original names, or go up a level with Back. Returning restores the previous folder selection. The explorer uses the same standard folders and case-insensitive paths as the emulator.

## Investigation notes

Normal PSP enumeration can assign missing FAT aliases and read every state in parallel. The host browser reads entries sequentially, keeps only file statistics for display and stops a stale listing on navigation. No changes to the card, game library or Dropbox are needed.

## Verification

The new test failed on the missing browse method. After implementation the build, 523 unit tests and four server checks passed. In Chrome, launcher, Memory Stick, touch and install checks passed both with and without motion. Saved and reloaded slot 3 of the bundled WebGPU Cube demo, navigated to PSP/SAVESTATES, downloaded a 2,900,122-byte state and verified Back restored SAVESTATES and exited at the root.

## Limits

Only persisted files appear here. Temporary mounted game data and installed games use separate stores. The current IndexedDB schema bundles metadata and bytes, so opening a folder of many large states can take time.

## Screenshots

Settings at 1049 × 816 before and after adding the explorer. The wave animation continues in the background.

![Before, Settings and the Memory Stick entry](./images/2026-12-21-memory-stick-browser/before.png)

![After, Settings and the Memory Stick entry](./images/2026-12-21-memory-stick-browser/after.png)

The Cube state remains available while the game is running.

![Folders on the card](./images/2026-12-21-memory-stick-browser/folders.png)

![Download slot 3](./images/2026-12-21-memory-stick-browser/files.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

> en settings pon una opción para explorar la memory stick

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
