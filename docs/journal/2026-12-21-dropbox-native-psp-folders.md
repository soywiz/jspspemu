# Store each Memory Stick save as a regular Dropbox file

## Problem

The app folder contained opaque, hash-named blocks. Listing an in-memory index hid changes made in Dropbox itself. Even refreshing that index would have left hand-created files invisible.

## Change

The Dropbox app folder is the root for PSP/SAVEDATA and PSP/SAVESTATES. Directory reads use files/list_folder on the requested directory and follow files/list_folder/continue cursors. File opens download the original bytes. Writes create missing parent folders and upload one ordinary file per PSP file with its own revision check. Publish PARAM.SFO after the data and icon. A rename writes the new paths before removing old paths. Refuse to remove a folder with remaining children. See the [Dropbox file access guide](https://docs.dropboxapi.com/dropbox-api/docs/file-access).

The worker passes the directory to the page. A whole state replacement stages immediately in IndexedDB and checks the remote revision during upload. Acknowledgements release staged bytes per file. FAT aliases stay transient for open remote records. Old manifests and blocks are ignored. There is no migration or deletion of previous Dropbox data. Installed games stay local.

## Investigation and verification

- The previous batch test expected three pending records after a failed transfer. Dropbox had already confirmed the directory, leaving two files pending. The test now verifies both the directory and the remaining work. A separate regression caught one unnecessary network request before staging a complete F2 state. It now makes zero.
- The build, 568 unit tests, 11 server checks and browser IndexedDB checks passed. All 33 selected PSP I/O and savedata integration cases passed before the final slot staging and alias refinements. Tests cover a manual move, cursor pagination, a concurrent edit, account isolation and a mismatched download.
- In two Chrome profiles with simulated Dropbox endpoints, Puzzle Bobble Pocket wrote PSP/SAVEDATA/ULJM050110000/DATA.BIN (56 bytes), ICON0.PNG (22,043 bytes) and PARAM.SFO (4,912 bytes). Data Load in the other already-running game requested those three paths. A separate launch also preferred them over conflicting local files. Signing out exposed only the original local files.
- Lights Sample transferred one regular .state file between two profiles. After an injected HTTP 503, F3 could open the pending state. Reconnecting removed the temporary file and queue entry once Dropbox acknowledged the upload.

## Limits

These tests did not write to a live account. Listing needs files.metadata.read, so a previous session may need a new login. Individual files have revision checks, but a group of files does not change atomically on Dropbox. A device should wait for upload confirmation before switching to another device.

## Prompts

> pero en dropbox se está gaurdando así, y debería guardarse como archivos normales. Crearse la carpeta PSP/SAVEGAMES etc. un arhcivo de la stick -> un archivo en dropbox y con la misma ruta

> no mantengas forma de recuperar partidas antiguas

> el fornato antiguo lo dropeamos

> que la carpeta de dropbox sea como un mirror de la estructura de carpetas de la PSP

> de forma que listar una carpeta, llama al método de listar carpetas de dropbox directamente, sin ningún archivo de mapping ni nada

> así si creo o muevo archivos a mano en el dropbox, será todo más fácil

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
