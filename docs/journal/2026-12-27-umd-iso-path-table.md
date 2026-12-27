# Read the ISO path table through the UMD file ioctl

## Problem

Def Jam: Fight for NY: The Takeover continued presenting black frames after the primary volume descriptor fix. The game loop was advancing, but its file thread retried ioctl `0x01020002` once per second. It requested 670 bytes, which matches the little-endian path table at sector 18 of this disc.

## Change

The ISO loader retains the table location and length from the primary volume descriptor. An open disc file can read that table on demand through either ioctl entry point. The copy leaves the file position and bytes beyond the table intact. Short output buffers fail, and the raw block device continues to reject the file command.

PPSSPP copies the descriptor's declared length, including any final partial sector. Jpcsp reads a single sector and copies the requested byte count. The test image places its table across two sectors to exercise the declared length beyond one sector. [PPSSPP ISO filesystem](https://github.com/hrydgard/ppsspp/blob/29f0a23d470b160606fe0c25f0f663baa3b8d226/Core/FileSystems/ISOFileSystem.cpp) · [Jpcsp UMD ISO file](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/HLE/VFS/iso/UmdIsoVirtualFile.java)

## Verification

- The regression test failed before the change with the unsupported-command error. All 684 unit tests and 12 local server tests passed afterward. The build and the `umd/raw_access/raw_access` and `umd/io/umd_io` integration fixtures passed.
- At 4× in Chromium, the new run issued each of the two ISO metadata requests once and proceeded to load game assets. The game played its intro, showed its autosave prompt and title, and opened its main menu and the one-on-one battle setup.

![Black background behind the startup HLE notice before the path-table fix](images/2026-12-27-umd-iso-path-table/before.png)

![The game reaches its opening credits behind the same HLE notice after the path-table fix](images/2026-12-27-umd-iso-path-table/after.png)

The captures show the same startup notice in both 4× runs with no input. The original run remained black. The patched run continued into the credits behind the notice.

## Remaining compatibility

The separate `sceMeMemory_driver` warning still occurs during boot. The player can dismiss it and continue. Combat and longer play need verification before marking the game as perfect.

## Execution metadata

- Date: 2026-12-27
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
