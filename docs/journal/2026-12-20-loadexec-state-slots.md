# Persist save states after a disc launcher replaces itself

## Problem

Choosing Boy in Harvest Moon: Boy & Girl (USA) starts `disc0:/PSP_GAME/USRDIR/hmpsp.prx`. Slot 1 looked saved, but the console reported “Persistent storage is unavailable for this launch.” Reloading the tab lost the state. This was an emulator checkpoint, independent of the game's saved data.

## Cause and change

The original path initialized persistence only for the launcher. Every replacement builds a new runtime and discards the old bindings. Set up a fresh graph for each loaded ELF and look up its five slots with the existing game, executable digest and CPU backend key. Notify both player controllers when the executable changes so the buttons track the new slot set.

A first attempt found the file but failed to decode it on a second launch. The virtual filesystem kept adding shadowed copies of `virtual/EBOOT.ELF`. This moved the reference paths of all subsequent mounts. Replace any previous file mount at the same normalized path, leaving other directories intact.

A Chrome run also reported “Start a game before saving or loading a state” while gameplay was running. Waiting for the slot lookup with automatic exit already enabled gave the scheduler an empty thread list. Enable automatic exit just before starting the replacement thread. The regression explicitly runs the scheduler during the lookup.

## Verification

- A new test loads displayWait, writes slot 3, switches to cubevfpu and back, verifies slot notifications and restores a byte of guest RAM. Before the fix the returning program had no slot. The final build, all 375 unit tests and the local server test passed.
- PSP fixture `modules/loadexec/loader` passed. Chrome with workers saved slot 1 in the abort-load prompt, reopened the disc in a fresh page and selected Boy. The slot reappeared. IndexedDB read the ULUS10142 state and the original prompt resumed at 30 FPS.

## Limitations

The matching program must be running to restore its checkpoint. Old session-only saves lost on reload have no backing file to recover. The rendering defects visible in this prompt are a separate issue.

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-20
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
