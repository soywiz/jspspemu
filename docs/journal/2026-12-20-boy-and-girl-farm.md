# Verify the first playable day in Harvest Moon: Boy & Girl

## Problem

The farm and the mayor appear during scripted movement. Reaching that scene did not establish that the launcher, dialogue and field controls worked together after the [slot](./2026-12-20-loadexec-state-slots.md), [border](./2026-12-20-scaled-short-lines.md) and [sprite](./2026-12-20-scaled-sprite-alpha-mask.md) changes.

## Checks and outcome

In worker Chrome with the US disc, the test tab closed during the first attempt at the childhood sequence. Reopened the game, chose Boy, restored the abort-load prompt from slot 1 and started a new game. Left a separate checkpoint in slot 2 at the farm. Advanced through the flashback and the mayor's instructions. At 6 AM on Monday the 2nd, walked from the table to the toolbox, crossed the room to the mat and exited to the yard. The mayor's greeting appeared with an intact text box. The counter showed 30 FPS during movement and after the map change. Saved that scene to slot 3 of the isolated profile.

Moved the disc from the visual issues folder to `ingame` after the control check. The Girl route, ordinary in-game saves, audio fidelity and later areas still need verification. This check changes no emulator code.

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-20
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
