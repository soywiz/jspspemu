# Keep the player toolbar available during PSP dialogs

## Problem

The player toolbar already painted above PSP system dialogs, but its idle rule still faded the controls and disabled their pointer events while a dialog was open. Keeping the toolbar visible also exposed an overlap with the savedata title and slot counter on screens where the two surfaces start at the same height.

## Change

The idle rule now keeps the toolbar visible and interactive for the lifetime of an open PSP system dialog. The savedata panel reserves the portion of the toolbar that overlaps the game screen. The panel uses the full height of the game screen when the existing letterbox space already clears the toolbar.

## Verification

- The browser regression failed against the earlier stylesheet because the idle menu button had pointer events disabled. The updated stylesheet passed in Chrome with WebGPU in both normal and reduced-motion modes.
- A guest ELF opened a ten-slot selector through `sceUtilitySavedata`. After the idle timer expired, the menu, state selector and quick save all passed hit testing. The menu suspended PSP input and restored the selected slot and focus on resume. An emulator state saved while the picker was open restored the picker after it had been dismissed. The toolbar faded again after the picker closed. The bundled Sprite Sample and the browser dialog and keyboard checks also passed.
- WebKit at 812 × 375 kept the title and slot count clear of the toolbar with reduced motion enabled. It paused, resumed to the focused slot and saved a state with the picker open.
- The retail MediEvil copy booted and restored a local gameplay checkpoint, but confirming Guardar partida from that checkpoint returned to the game's pause menu without opening the PSP picker. The browser test ELF verified the actual `sceUtilitySavedata` flow in both engines.
- The production build, all 1,586 unit tests, and all 14 local server tests passed. In a first unit run alongside browser checks, a USB camera microphone test did not report its buffer at the expected guest timestamp. The same test passed with the browsers closed.

The captures use the same second slot in the PSP test program, a 1280 × 720 viewport and the idle timer elapsed. Both captures are between animation sweeps.

![The previous idle picker with the player toolbar hidden](images/2026-12-30-psp-dialog-idle-toolbar/before.png)

![The idle picker with the player toolbar accessible above the title and slot count](images/2026-12-30-psp-dialog-idle-toolbar/after.png)

## Execution metadata

- Date `2026-12-30`
- Provider `OpenAI`
- Model `Unavailable (not exposed by runtime)`
