# Follow hand-created Memory Stick folders in Dropbox

## Problem

The first directory implementation still restricted live access to SAVEDATA and SAVESTATES. A manual move into another folder made the file disappear from the connected stick. A regression test failed to find a top-level folder named Notas. An extended test exposed a second bug. Renaming a file outside the two standard folders created the destination but left the source in place.

## Change

Separate the live mount from explicit bulk transfers. The live mount lists the app root and individual subfolders, preserving user-created names and paths. Use the same path rules for reads, staged writes, renames and deletions. Resolve literal folder names before trying FAT aliases. Before deleting a directory, check the unfiltered Dropbox listing for remaining children.

The ISO and PSP/GAME trees, including numbered firmware game folders, stay local. The old index and hash-named blocks remain hidden and untouched. Manual import and export remain limited to saves and states. Connecting an account does not upload unrelated existing local files.

## Verification

The build, 569 unit tests, 11 server checks and 19 PSP file and savedata cases passed. In an isolated Chrome profile with simulated Dropbox responses, the Memory Stick browser showed PSP/Personal/movido.dat. Moving it externally to Notas made the original folder empty on the next visit. Download requested /Notas/movido.dat and kept the filename. The tests also cover accented filenames, moves and deletes initiated by the emulator, and game exclusions.

## Limits

Folder contents refresh when enumerated. An already-open file handle retains its bytes until closed. Files manually placed in the app folder are visible to software running on the connected stick, subject to the exclusions above.

## Prompts

> que la carpeta de dropbox sea como un mirror de la estructura de carpetas de la PSP

> de forma que listar una carpeta, llama al método de listar carpetas de dropbox directamente, sin ningún archivo de mapping ni nada

> así si creo o muevo archivos a mano en el dropbox, será todo más fácil

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
