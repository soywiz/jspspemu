# Persist completed PSP game data files in one write

## Problem

EyePet Adventures installed a roughly 183 MiB data archive in 640 KiB increments. Each increment reopened the previous archive from IndexedDB and rewrote every byte copied so far. The guest continued polling the installer while presentation fell to 2 FPS.

## Change

The install reads the existing 640 KiB increments and reports progress after each. It stages the current file in memory and writes it through the existing Memory Stick path when all its data is ready. An abort discards the staged bytes for the current file. A restored installation reads its recorded prefix from the disc and resumes at the saved progress.

PPSSPP keeps an output file handle open across updates and streams writes directly into a native filesystem. The browser Memory Stick stores whole files in IndexedDB. Staging avoids repeatedly copying the growing archive and keeps incomplete data out of Dropbox uploads.

## Verification

- The existing utility syscall fixture now checks that a previous complete file survives the first update, that the completed file contains the exact source bytes, and that aborting a partial install leaves no partial archive. The first-update assertion failed on the previous build with both the JavaScript JIT and interpreter.
- A fresh headless Chrome profile with the Apple WebGPU adapter and Wasm CPU backend completed the European EyePet installation. The installed archive occupied roughly 183 MiB. The browser overlay showed 30 FPS in both samples around the copy and the game advanced to its title and credits. The previous build reached 2 FPS during the same install stage with repeated reads of the growing archive.
- The production build passed. The combined install and path test run passed 1,331 unit tests and 12 local HTTP tests.

The installer retains one file in memory at a time. A save state restored mid-install depends on the original disc being mounted to rebuild the staged prefix.

## Execution metadata

- Date 2026-12-29
- Provider OpenAI
- Model Unavailable (not exposed by runtime)
