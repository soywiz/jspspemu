# Raw UMD sector commands and Pangya boot

## Problem

Pangya Fantasy Golf (USA) exited the last guest thread before presenting a frame. Its boot sequence opens `umd1:`, times a seek and a one-sector read at sector 0, then repeats the operation at sector 409600. The device lacked both commands.

## Change and investigation

- Implemented seek, read and position queries on raw UMD handles. A seek consumes a full 16-byte packet including a signed sector offset and origin, even for an advertised four-byte argument. It checks bounds before changing the cursor. Reads reuse the ordinary blocking and asynchronous sector transfers.
- PPSSPP `ee224a78` (`Core/HLE/sceIo.cpp`, `Core/FileSystems/ISOFileSystem.cpp`) delays a seek by about 15 ms and models 100 ms positioning on a jump over 100 sectors. Jpcsp `00ac4d6d` (`UmdIsoVirtualFile.java`) agrees on the sector units and seek origins. The first raw read here starts with unknown head position. A long jump or cold read sets a minimum completion time, counting host I/O towards it.
- Adding the commands with 15 or 40 ms on seeks alone still ended the guest. Delaying only the second read also failed. Modeling the initial read and the long jump allowed boot. The change applies to raw block handles, with no title check.

## Verification

The cube ISO regression failed before the change with 640/641 unit tests passing. The new build passed all 641, all 12 player/server tests and all 14 enabled PSP I/O cases. Coverage includes unaligned seek, relative negative offsets, async completion, bounds, busy descriptors, sector data and position.

The same cold launch in Chrome with WebGPU, desktop 4× and fast-forward off, approximately four seconds after selecting the ISO, now shows the autosave screen.

![Black screen before the first frame](images/2026-12-23-raw-umd-ioctl/before.png)
![Pangya autosave notice after startup](images/2026-12-23-raw-umd-ioctl/after.png)

## Remaining risks

After creating a profile and starting a new game, the story dialogue advances to a loading screen that repeatedly tries to open `fly_pangya_pow.vag`. No loose file with that name appeared in the ISO tree. The game moved to `2. hangs-ingame` pending investigation of the asset load. Timings are approximations. Titles using many discontinuous raw reads may take longer to load.

## Execution metadata

- Date — 2026-12-23
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
