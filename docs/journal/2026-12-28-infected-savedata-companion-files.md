# Save the Memory Stick background requested by Infected

## Problem

After creating an officer in the European release (`ULES00338`), the system save dialog reported success and Infected showed a Memory Stick error. The game used `LISTSAVE` and supplied an 8,270-byte icon and an 84,546-byte background. When the dialog closed, the game tried to open `PSP/SAVEDATA/ULES003380000/PIC1.PNG`. The previous emulator had written the icon and the main save file and omitted the background.

## Change

Use the four PSP media descriptors when writing a savedata directory or reading it back. Store the files alongside the save payload in the local directory transaction. Preserve the existing upload queue and file paths. Clamp each optional load to the guest buffer capacity and return its actual byte count through the corresponding descriptor. An absent companion file remains optional for existing saves.

PPSSPP copies the four common companion files and limits each load to its guest buffer. Jpcsp also loads the background and sound alongside the save data. [PPSSPP write and load](https://github.com/hrydgard/ppsspp/blob/facf1f401c5fe1cf56c66463352c80ec1f2f7419/Core/Dialog/SavedataParam.cpp#L610-L682) · [Jpcsp write and load](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/HLE/kernel/types/SceUtilitySavedataParam.java#L594-L662)

## Verification

The new savedata unit case failed before the change and passed afterward. It verifies all three newly written files and checks that loading into a two-byte buffer preserves adjacent memory. The build, 1,124 unit tests, 12 web server checks and five PSP savedata fixtures passed.

Recreated the officer in Chrome on separate test origins. The previous build wrote the 65,536-byte `INFECTED.BIN`, lacked `PIC1.PNG` and showed the game’s Memory Stick error after closing the system dialog. The updated build wrote `PIC1.PNG` at 84,546 bytes in the officer slot and in the subsequent `9999` autosave directory. It wrote the 36-byte `INFECTED.DIR` and returned to the game’s main menu with the new officer selected.

## Remaining gameplay performance

An earlier instrumented street replay after the doubled-alpha blend fix presented 92 frames over 92 guest vblanks at 4×. The guest advanced 1.535 s in 3.203 s of host time. At 1× it advanced 1.886 s in 3.203 s, still presenting once per guest vblank. Fast-forward at 1× gave similar numbers. About 29 presented FPS at 4× reflects an emulator slowdown in that scene. The guest cadence during this test was near 60 vblanks per emulated second. This measurement did not use physical PSP hardware.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
