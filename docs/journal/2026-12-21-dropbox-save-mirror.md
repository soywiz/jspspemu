# Read and write PSP saves through Dropbox on demand

## Problem

The launcher stored a Dropbox session but only used it for manual backups. The emulator and the Memory Stick browser opened independent local databases. The first regression tests found no remote slots and no cloud writes.

## Change

The launcher now mounts a save mirror for each connected game. The existing v1 index describes the files and their content blocks. The VFS reads metadata for directory entries, FAT aliases and state slots. Opening a file pulls only its blocks and checks their lengths and hashes. Replacing a complete state skips the old data. The local transaction commits first, then the mirror uploads changed blocks and updates the index using [Dropbox revisions](https://developers.dropbox.com/dbx-file-access-guide). A temporary empty file during a create or truncate stays local until written or closed.

Only descendants of PSP/SAVEDATA and PSP/SAVESTATES qualify. Manual uploads preserve cloud-only records. The CPU worker sends save operations to the page over a dedicated port. The credentials stay on the page and out of serialized game state.

## Verification

The build, 551 unit tests, six server tests and all 33 enabled I/O and savedata PSP cases passed. Tests include metadata-only enumeration, overwrites, renames, recursive deletion, shared blocks, stale revisions, damaged data and the worker port.

In isolated Chrome profiles with simulated Dropbox responses, Lights saved with F2 in a worker and loaded with F3 on the main thread of a fresh profile. The reverse pairing also worked. Each launch fetched one index and each load downloaded one block. A simulated HTTP 503 left a usable local state and displayed a warning. Logging out stopped requests. The PSP autosave fixture wrote DATA.BIN and PARAM.SFO and removed both during cleanup.

## Limits

No real Dropbox account was accessed. The index is read at mount. Network failures and revision conflicts switch the current mount to local storage. A manual upload after closing the game can publish local changes. Remote records take precedence on a new connected mount. Unreferenced blocks from older saves remain in Dropbox.

## Screenshots

Same connected settings dialog in Spanish with a simulated session. The text distinguishes automatic access from manually uploading existing local saves.

![Before, Dropbox settings](./images/2026-12-21-dropbox-save-mirror/before.png)

![After, Dropbox settings](./images/2026-12-21-dropbox-save-mirror/after.png)

## Prompts

> dropbox sincroniza todos los archivos o cuando se escribe en la memory stick el vfs guarda y lee directamente de dropbox cuando está disponible?

> porque la idea es que sea así

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
