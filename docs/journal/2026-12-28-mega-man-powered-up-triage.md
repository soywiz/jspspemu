# Verify Mega Man Powered Up in gameplay

## Result

Tested the USA release on `c08e12e2` in isolated Chrome. Used the JavaScript backend, normal emulation speed, and 4× rendering with a 2048 × 1088 WebGPU backing store. The game's autosave dialog accepted creation of fresh system data. Subsequent requests read back `PSP/SAVEDATA/ULUS10091MMPUSYS/SYSTEM.DAT`.

The title's Continue option displayed an empty list of campaign saves. Back returned to the title menu, where New Game opened New Style and Normal difficulty. Completed the opening platforming section, climbed the ladder to Dr. Light's lab, and continued as Mega Man with the Buster. Movement, jumping, climbing and shooting responded, and enemy hits reduced the health meter.

The player reported 60 FPS in all twelve opening traversal samples. In the first armed section it reported 53 FPS in two samples, 58 FPS in the next, and 60 FPS for the remaining nine. There was no emulator error dialog during the route. Later levels, Old Style, the level editor and sustained performance remain unverified.

Moved the ISO from `@untested` to `ingame` and verified both paths. The file stayed in the local library.

## Execution metadata

- Date · 2026-12-28
- Provider · OpenAI
- Model · Unavailable (not exposed by runtime)
