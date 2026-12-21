# Group emulator states by game ID

## Problem

The player put every slot and every game directly under `PSP/SAVESTATES`. The 40 hexadecimal digits identify the executable. The launcher computes its SHA-1 over the ELF bytes and pairs it with the game ID and CPU backend. Keeping that identity prevents a different executable with the same disc ID from accidentally selecting the wrong snapshot.

## Change

Save new states in `PSP/SAVESTATES/<game ID>/`. Use the same normalized ID as the filename, including the module name fallback for homebrew. Keep the existing filename, slot suffix and serialized identity. The first state creates its implicit local parent as part of the same write. The background uploader creates the physical Dropbox folder using the same path.

Look for both the grouped path and a matching flat .state file when refreshing slots. Remember the chosen path in the running emulator. Prefer the grouped copy on collisions. No state bytes are moved during discovery. In-game saves stay in `PSP/SAVEDATA`.

## Verification

The two new tests failed on the previous build. A local save produced a file at the root and a nested write on the connected stick failed because the folder did not exist. Tests now exercise first write, a hyphenated game ID, the default filename, slot 3, flat file discovery, collision priority and isolation across executable changes. The build, 575 unit tests, 11 server checks and 19 PSP file and savedata tests passed.

In isolated Chrome profiles with simulated Dropbox responses, Puzzle Bobble Pocket saved slot 3 under `PSP/SAVESTATES/ULJM05011/`. The second profile discovered and loaded the same state. Lights saved to `PSP/SAVESTATES/UCJS10041/`, loaded locally during an HTTP 503 and uploaded after reconnection. A second profile loaded the published file.

## Limits

Flat files remain in place. If the grouped state is removed, an existing matching flat file becomes visible again on refresh. The tests did not modify a live Dropbox account.

## Prompts

> qué es el hash largo de los savestates?

> podemos guardarlos en una carpeta por juego? aunque luego dentro tenga el id del juego y el hash igualmente? para no acabar con una carpeta con muchos savestates de juegos distintos

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
