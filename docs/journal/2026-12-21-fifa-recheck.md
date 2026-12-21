# FIFA 14 Spanish release — profile and match recovery

## Problem

The goal kick originally blocked real-time play. A faster still camera alone does not establish that the saved profile and an active match can both resume.

## Verification

- Created the TURBO profile with autosave and started a quick match between Osasuna and Athletic Bilbao. In the first half, checked scoring, the radar, passes, sprinting, a shot and the set piece. The [blend change](./2026-12-21-fifa-live-destination.md) restored the 4× camera and subsequent play to 30 FPS on repeat runs.
- Reloaded the player without measurement hooks and selected the Spanish disc again. The native loader read the 35,496-byte `PSP/SAVEDATA/ULES01590001/DATA.BIN`. The main menu showed TURBO and the Osasuna crest. The player independently recognized all three emulator slots.
- Restored slot 2 again in this clean session, took the kick, paused at 0–1 with 84:04 remaining and resumed. The pause transition briefly showed 21 FPS before settling at 30. Play resumed at 30–31 FPS.

## Classification and limits

Moved the local disc from `ingame` to `perfect` for these checks. Cold transitions can still hitch briefly. This pass did not cover career mode, every camera or a full season.

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
