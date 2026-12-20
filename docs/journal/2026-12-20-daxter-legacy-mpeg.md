# Honor the MPEG 1.04 memory layout in Daxter

## Problem

The Spanish version of Daxter jumped from New Game to the street with TEXT ???? NOT FOUND in place of its first hint and pause menu entries. The localized files were present. The game looked up gameplay IDs in the small introduction table. Changing the system fonts would have left the same missing IDs.

## Investigation

Daxter loaded sceMpeg_library version 0x0104. Its work area started at 0x08bc66e8, its ring at 0x08bd1ad0 and the handle immediately after the ring at 0x08bd1afc. We reported 64 KiB and wrote a modern AVC descriptor across the ring and handle. The first stream query and stream registrations then returned -1. The game skipped the movie and never switched back to gameplay strings.

[PPSSPP](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/Core/HLE/sceMpeg.cpp) switches work sizes and ring GP handling at version 1.05. [Jpcsp](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/HLE/modules/sceMpeg.java) also uses 0xb3db bytes for the older library.

## Change

Query the loaded module version through ModuleManager. Older libraries get a 0xb3db-byte work area and a 44-byte ring. The callback uses the caller’s GP and the decoder skips the newer in-memory AVC descriptor. Versions from 1.05 and the built-in default retain the 48-byte ring and 64 KiB allocation. Module unload restores the default without a separate version cache.

## Verification

- The new regression first reported 65536 instead of 46043. It checks both versions, adjacent memory, stream registration, available packets, deletion and unload.
- The build, 454 unit checks, both server checks, 35 MPEG and PSMF player autotests and six media state tests passed.
- A temporary layout experiment restored video and audio stream registration. A separate cold run of the rebuilt player played the opening movie through to the street. The Spanish movement hint and pause menu appeared and the game resumed at 30 FPS.

## Remaining risk

A state captured after the old initialization failure already contains the wrong text table. Restarting from New Game was verified. Older library behavior for invalid movie packets and games that directly inspect the private AVC descriptor remains untested.

## Screenshots

The first playable street after starting a new game in Spanish at 4×. The camera and player position are unchanged. Street traffic moves while the hint is visible.

![Before, Daxter in the first plaza](./images/2026-12-20-daxter-legacy-mpeg/before.png)

![After, Daxter in the first plaza](./images/2026-12-20-daxter-legacy-mpeg/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

> y el daxter saca text not found en ingame

## Execution metadata

- Date — 2026-12-20
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
