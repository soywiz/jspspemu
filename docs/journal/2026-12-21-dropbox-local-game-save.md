# Finish an in-game save before the Dropbox upload

## Problem

Puzzle Bobble Pocket waited on a directory listing when leaving Option. Blocking the simulated Dropbox response left the phone profile on Exit with zero records in IndexedDB. Releasing it showed four sequential directory listings for the folder and its three files. F2 already staged a complete emulator slot locally. The in-game path still opened each file separately.

## Change

Pass the complete save from sceUtility to the Memory Stick as a directory and file list. For an account-backed stick, commit the directory, payload, optional icon and PARAM.SFO in a single IndexedDB transaction. Notify the page once the transaction succeeds. The existing uploader creates ordinary files, checks revisions and publishes PARAM.SFO last. Release the matching staged records together so a failed final upload leaves the save readable offline. Later writes supersede only the matching paths.

Use pending data for exact reads and for a follow-up write comparing the staged SFO. The picker builds its confirmation from the bytes just written and the previous listing. Actual folder listings still go to Dropbox. Local sticks retain the regular directory and file operations.

## Verification

The original auto-save regression returned a PSP access error. Further failing tests exposed a fresh folder lookup for the confirmation, a read from Dropbox after a partial upload and a second lookup when writing a sibling file. These now pass. Tests cover a local storage failure, two saves before upload, optional icons, immediate reload, overwrite and restart after interruption.

The build, 573 unit tests and 11 server checks passed. The first implementation passed 33 PSP I/O and savedata cases. Chrome passed the IndexedDB upgrade and queue checks. With simulated HTTP 503 responses, Lights loaded a pending F2 state locally and another profile loaded it after recovery.

In isolated Chrome profiles running Puzzle Bobble Pocket, the phone reached Mode Select with all network responses for the save blocked. Four records and four markers were pending. After release the desktop game loaded DATA.BIN (56 bytes), ICON0.PNG (22,043 bytes) and PARAM.SFO (4,912 bytes) from PSP/SAVEDATA/ULJM050110000. Blocking only the final upload also left all four records available locally.

## Limits

The transfer tests use simulated Dropbox responses. Browsing slots, resolving FAT aliases and editing files that require existing remote bytes can still wait for the service. A suspended page may resume its pending uploads when reopened with the same account.

## Screenshots

Puzzle Bobble Pocket in the same mobile Chrome viewport at 2×, 1.8 seconds after releasing Circle on Exit. Dropbox responses were held in both runs. The earlier build stayed on Exit. The new build returned to Mode Select.

![Before, Puzzle Bobble Pocket after confirming Exit with Dropbox stalled](./images/2026-12-21-dropbox-local-game-save/before.png)

![After, Puzzle Bobble Pocket after confirming Exit with Dropbox stalled](./images/2026-12-21-dropbox-local-game-save/after.png)

## Prompts

> el guardado debe ser rápido en local y subirse a dropbox de fondo

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
