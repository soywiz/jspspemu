# Preserve earlier chunks when installers seek after O_TRUNC

## Problem

LittleBigPlanet reported damaged save data on a clean Memory Stick. The recorded savedata calls found no previous profile, then created the profile and install directories. The game reopened GUI.ARC with write, create and truncate for each 1 MiB block, sought forward and wrote the next block. The emulator zeroed every preceding block, including the archive header.

## Investigation and change

The trace ruled out an unwanted Load selection for this title. PPSSPP's DirectoryFileSystem at `cde820ca0632f70551369189e8f29146da5858c1` tracks a logical truncated size and Jpcsp's LocalVirtualFile at `00ac4d6daedd89c0492093ae83fb0d3d819af414` truncates on first write. StorageVfs exposes size zero on open and retains the old contents on that handle until its first successful write. Only bytes before the write offset survive. Save states can carry this pending prefix across a restart. Closing without writing leaves the file empty.

## Verification

Two new unit tests first read 0,0,6 and 0,0,4 instead of 1,2,6 and 1,2,4. The build, 364 unit tests, server test and all 14 PSP I/O integration cases passed. In an isolated Chrome profile, selected Español and accepted the Memory Stick notice at the same player size. The original run stopped at the error. The fixed run completed installation, played the introduction and reached the tutorial. The second image is necessarily later in the game. Moving right with the analog stick scrolled the level at a displayed 30 FPS. Relaunching with the same storage passed the installation step again.

![The damaged data dialog blocking startup](images/2026-12-20-memory-stick-truncate/before.png)

![Sackboy running to the right in the tutorial after a fresh installation](images/2026-12-20-memory-stick-truncate/after.png)

This change cannot reconstruct bytes already lost in older installations. No user data was cleared. Concurrent truncations of the same file by independent writers remain unverified. The first level alone does not establish full compatibility.

## Prompts

- Hay juegos que señeccionan por defecto cargar en vez de juego nuevo y me da la sensación de que hay algo mal en detectar si hay partida nueva en algunos juegos
- No sé si el little big planet saca eso. Eran algunos juegos. Tampoco sé si sigue pasando o si lo has arreglado

## Execution metadata

- Date 2026-12-20
- Provider OpenAI
- Model Unavailable (not exposed by runtime)
