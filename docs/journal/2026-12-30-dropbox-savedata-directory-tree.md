# Index Dropbox savedata directories during game scans

## Problem

WipEout Pulse lingered at the publisher splash with a populated Dropbox Memory Stick. A trace of the European release showed repeated walks from `ms0:` through `PSP/GAME`, `PSP/SAVEDATA`, and `MUSIC/WIPEOUT`. It enumerated every synthetic save directory and read filenames of unrelated saves without opening their files. It also enumerated a synthetic MP3 in the game's documented custom soundtrack directory. The trace establishes the scope of the directory walk and leaves the caller's full purpose unverified. [PPSSPP custom background music reference](https://www.ppsspp.org/docs/reference/custom-background-music/)

Opening each directory through `StorageVfs` listed its parent, then listed the directory itself for its contents. With the directly mounted Dropbox adapter these operations became serial round trips, even when every directory was visited just once per pass.

## Change

On the first lookup under `PSP/SAVEDATA`, fetch the recursive Dropbox metadata listing, follow its pagination cursor, and index the result by parent directory. Concurrent lookups share the refresh. Each mount retains the tree for five seconds and refreshes it after a local savedata upload or deletion. File contents still load on demand, and emulator state slots retain their direct remote listings. [Dropbox file access guide](https://docs.dropboxapi.com/dropbox-api/docs/file-access#traversing-files-and-folders)

## Verification

Browsers booted the local ISO with Wasm and WebGPU at 1×. The harness used an isolated synthetic Dropbox session, 96 savedata directories, two recursive metadata pages, and 16 ms of simulated response delay per request. The control used direct Dropbox listings on the same build. Both engines enumerated all 96 directories, with zero save content downloads. One recursive request and one continuation served the candidate's repeated scans.

| Browser | First pass with direct listings | First pass with indexed listings |
| --- | ---: | ---: |
| Chromium headless | 3,559 ms | 178 ms |
| WebKit headless | 3,593 ms | 300 ms |

The worker-port regression covers a paginated scan with empty directories and case-insensitive lookups. Restoring direct listings makes its request count assertion fail. The freshness test covers uploads, deletions, new mounts, and direct state-slot updates. The build, unit and server suites, and four Wasm integration checks for directory I/O and savedata passed. Live Dropbox latency and changes from a second device during the five-second freshness window remain outside the browser measurement.

## Execution metadata

- Date `2026-12-30`
- Provider OpenAI
- Model `Unavailable (not exposed by runtime)`
