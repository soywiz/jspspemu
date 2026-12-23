# Select the guest RAM layout before boot

## Problem

The English-patched Monster Hunter Portable 3rd HD ISO failed at ELF allocation. The browser displayed [object Object]. The loader had exhausted the 32 MiB configuration before the first guest frame.

## Investigation and change

A diagnostic build with 64 MiB reached character creation. Using that size for every game would change free-memory queries, allocation addresses and model detection. The disc identifies itself as NPJB40001 and has no MEMSIZE field. Checking only that flag would miss this release.

- PPSSPP ee224a78 selects the layout in Core/PSPLoaders.cpp and lists NPJB40001 as a 64 MiB remaster without doubled texture coordinates in Core/HDRemaster.cpp. Jpcsp 00ac4d6d also checks the numeric MEMSIZE value in Loader.java.
- Read only the optional PARAM.SFO through the existing bounded resource reader. Select extended memory for numeric MEMSIZE 1 and for the HD remaster's disc ID. Retain the ordinary layout for the portable edition and unmarked files.
- The CPU worker opens the stream once and reports the selection before the browser allocates shared memory for both workers. Both participants validate the same byte count, including WebAssembly page padding. Main-thread and headless boots reuse the Memory object and reset its backing views when the size changes. Explicitly supplied RAM stays fixed.

## Verification

The two new tests initially reproduced a 32 MiB allocation and a shared-memory length mismatch. After the change the build passed 645 unit tests, 12 web tests and 14 PSP I/O tests. The cube ISO test boots four times with different SFO fields. Both shared allocation paths transfer the last word of the extended area.

In Chrome with WebGPU and split workers, the bundled cube.iso and lights.pbp links both rendered at 60 FPS without page errors. The HD ISO reached the title, created and saved Hunter, and reached the playable hot spring at 30 FPS. Saving state to slot 1 succeeded. The opening movie still showed black frames while its ring buffer advanced. This needs a separate playback investigation.

Both views show a cold launch of the same ISO without input, about five seconds from selection, at desktop 4×.

![ELF allocation failure in the launcher](images/2026-12-23-extended-ram-boot/before.png)

![First publisher screen with extended RAM](images/2026-12-23-extended-ram-boot/after.png)

## Remaining risks

Metadata probing can repeat container index reads, especially on compressed or remote discs. The change covers one known remaster profile. Other releases with no MEMSIZE field need independent verification.

## Execution metadata

- Date — 2026-12-23
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
