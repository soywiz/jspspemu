# Tekken startup and savedata dialogs

## Problem

The European and Australian Tekken Dark Resurrection v2.00 initially reported an empty executable magic. After boot recovered, some startup dialogs drew a frame without their text.

## Changes and investigation

Disc loading now falls back to the real EBOOT when BOOT is a placeholder (`e66d6da`). Another startup hang required an idle scheduler wake when a browser completion schedules a guest timer (`a447cd1`). Savedata updates triggered by the game's VBlank interrupt now start the operation without suspending the interrupt handler (`7fd670e`).

The empty magic, the GE draw-sync wait, and the empty savedata prompt appeared at different points. The game was probed with JavaScript, the interpreter, and WebAssembly. A visible dialog frame alone did not establish that its lifecycle or text had recovered.

## Verification

The retained traces cover boot, the savedata prompt, and the menu. A recorded mixed test run passed 114 of 118, so it is insufficient as a full-suite result. The later character-selection to gameplay failure has its own journal entry.

## Execution metadata

- Date: 2026-12-19
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
