# Show PSP titles and icons for installed games

## Problem

The launcher showed the entire disc filename and a generic card even when a game supplied its own title and artwork.

## Change

The launcher reads PARAM.SFO and ICON0.PNG from the PBP resource table or the PSP_GAME directory. For the library, ISO traversal stops before the nested data directories. CSO and CHD use their existing readers. Small zipped EBOOT packages and homebrew discs are supported too. Missing or invalid optional data falls back to the file name and card icon.

A second IndexedDB store holds the small records. Installation and removal change both stores in one transaction. Version 1 entries are indexed on first use, including empty results. Cached entries can be listed without reading the disc file.

## Verification

- Built the player and passed 521 unit tests and three server tests. New coverage checks the last byte read from a PBP, missing icons, invalid offsets, and matching ISO and CSO titles.
- Installed the 1.2 GB Liberty City Stories disc in an isolated Chrome context at localhost:8001. Seven file slices read 25,689 bytes for metadata. The next page load read none and showed the same title and 144-pixel icon.
- Seeded a version 1 database with the bundled Cave Story PBP. The first launch read up to byte 3,424. Reloading read no slices. Removing the game also removed the cache entry.

## Limits

Large compressed ZIP entries are skipped because the ZIP reader inflates the entire entry. An older open tab can block the IndexedDB schema upgrade. The app explains how to release it.

## Screenshots

Chrome at 1049 × 816 with the same disc selected after installation. The clock and background waves advance independently.

![Before, Grand Theft Auto Liberty City Stories in the installed list](./images/2026-12-21-installed-game-icons/before.png)

![After, Grand Theft Auto Liberty City Stories in the installed list](./images/2026-12-21-installed-game-icons/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

> si tenemos el icono y nombre del juego, podríamos cachearlo y sacarlo del PBP, no?

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
