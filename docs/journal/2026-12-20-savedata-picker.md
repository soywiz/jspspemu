# Let the player choose a Memory Stick save in ListLoad

## Problem

Choosing Continue in Tales of Phantasia: Cross Edition silently returned to the title animation. With more than one eligible save the utility would load the first one automatically. The emulator's F2/F3 state slots are independent of this PSP dialog.

## Investigation

A clean Memory Stick ruled out a false positive in the game's initial list request. ULJS00293 queried -P* with a capacity of 99 and received zero results. Its next request asked for free space only. The game still highlighted Continue. Pressing Circle sent ListLoad with an ordered list starting at -P00. The previous implementation immediately returned 0x80110307.

[PPSSPP's save dialog](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/Core/Dialog/PSPSaveDialog.cpp#L832-L946) waits for Back on an empty list. [SavedataParam](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/Core/Dialog/SavedataParam.cpp#L1617-L1757) matches the game's names, reads ICON0.PNG and takes text from PARAM.SFO. Jpcsp's sceUtility at 00ac4d6daedd89c0492093ae83fb0d3d819af414 also filters the list before showing it. Forcing New Game would change a game-owned menu.

## Change

ListLoad in the player now stays in PROCESSING while the player chooses. Each wildcard matches one unused directory. The requested focus, language, date format and confirmation button apply to the dialog. A successful load returns the chosen suffix and data. A failed load lets the player retry. Back cancels a populated list or reports no data for an empty one. The browser request stays outside serialized state and reopens after restore. Automatic loads and noninteractive host behavior are preserved.

## Visual check

Same isolated Chrome profile and default WebGPU settings. Start at the title, leave Continue highlighted and press Circle. Both frames were captured about 3.3 seconds after releasing Circle. The moving forest varies between runs.

![Before, the game has already returned to the animated forest without an explanation](images/2026-12-20-savedata-picker/before.png)

![After, Load waits for Back and explains that there is no saved data](images/2026-12-20-savedata-picker/after.png)

A separate test origin used three synthetic save folders with metadata and previously captured game screens as test icons. These are fixtures for the picker, not claims about the artwork this game normally writes.

![Second of three test saves focused, with its preview, date, size and description](images/2026-12-20-savedata-picker/list.png)

## Verification

Three new tests failed against the automatic path. The final unit run passed 370/370 including wildcard selection, cancel, successful payload and name writeback, retry, and reopening after snapshot restore. The restore fixture initially bound the already active dialog as a permanent object. Binding the baseline before opening it reproduced the emulator lifecycle. The TypeScript build, isolated server test and 11 targeted PSP savedata integration cases passed.

Chrome with the CPU worker checked that Circle does not dismiss the empty notice and Cross does. Keyboard arrows, pointer clicks and a simulated browser gamepad navigated the three test entries. Loading the intentionally incomplete second entry displayed a failure and returned to 2/3. Back then exited.

## Risks

The visual test uses synthetic metadata. A complete save produced by Tales has not been reloaded in Chrome. The successful payload check runs against the utility in memory. Preview files larger than 1 MiB are skipped. This change covers ListLoad. ListSave and delete dialogs have separate behaviors.

## Prompts

- Sale continue en vez de new game no?
- A todo esto. Tenemos implementado selector de partida para cargar con scteenshots como en la psp?
- Eso es lo que hace ppsspp? Queremos hacer lo mismo que se haga allí

## Execution metadata

- Date: 2026-12-20
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
