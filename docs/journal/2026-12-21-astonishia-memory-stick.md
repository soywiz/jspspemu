# Check LOAD on a blank Memory Stick in Astonishia Story

## Question

Astonishia Story (Europe, ULES00363) highlighted LOAD on a test card containing saves from other games. Could the emulator have incorrectly reported a matching save?

## Findings

Started from the disc on build `9d36fc56` with a separate, initially empty IndexedDB database for the test card. Traced savedata initialization and file opening, directory and stat requests in the test CPU worker. The game queried the devices three times before displaying the menu. It had made no savedata request and had not opened any save files when LOAD was already highlighted. Cross issued the first request, LISTLOAD (4) for ULES00363, and the picker reported that there was no saved data. Kept the game's initial selection unchanged.

## Checks

- Back, Start, Up and Cross led to NEW. Played through the inn dialogue to Rudelberg. At 4× the menu presented 186 frames in 3.101 seconds. Walking west from the inn presented 240 in 4.021 seconds with 241 vblanks. The clock advanced 4.026 seconds. The counter briefly dropped during transitions.
- The system menu had silent samples, so checked again outside it. The game started its ATRAC3 thread on returning to town. All 30 packets on channel 9 in 1.4 seconds contained audio, and the captured music sounded continuous.
- Saved using the game's System menu and separately made an emulator state in slot 1. The native save wrote `ULES00363DATA00/SECURE.BIN` (28,877 bytes), an icon and PARAM.SFO.
- Restarted from disc with the same isolated storage and without syscall tracing. Loaded through the game's title screen and returned to Lloyd outside the inn. Loaded slot 1 independently, opened the 32-entry picker, declined an overwrite and moved to DATA01.

## Scope

Together with the [first two battles](2026-12-20-astonishia-opening.md), these checks support moving the local disc to `perfect` for the tested scenes. Later chapters and original hardware menu behavior remain unverified. No code change was necessary.

## Screenshots

The same LOAD request at 4× before saving and after restarting from the disc with the first Rudelberg save. The change is the contents of the isolated card.

![Before, Astonishia Story Memory Stick load dialog](./images/2026-12-21-astonishia-memory-stick/before.png)

![After, Astonishia Story Memory Stick load dialog](./images/2026-12-21-astonishia-memory-stick/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

> Hay juegos que señeccionan por defecto cargar en vez de juego nuevo y me da la sensación de que hay algo mal en detectar si hay partida nueva en algunos juegos

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
