# Verify the carriage encounter and the burning village in Castlevania

## Test route

Started the European release (ULES00841) at the default 4× scale in Chrome with both workers and JavaScript. After accepting the autosave prompt and skipping the opening, created the first player as AAB. Started Richter's game, saved slot 1 during the storm and slot 2 on the carriage.

The apparent repeat of the encounter followed loss of health to the scythe. The remaining life count fell. Moving and whipping through the next attempt let the story proceed past Death to the burning village. Saved slot 3 there, moved right, jumped and hit the first torch. Picked up the heart and reached a skeleton near the stairs.

## Verification

- WebGPU presented 135 frames in 4.500 seconds in the carriage sequence and 132 in 4.402 seconds during combat. Both sampled audio channels carried signal. The rain, scythe trail, horses and HUD remained visible.
- In the village, 129 frames in 4.320 seconds at 1920×1088, with 4.306 guest seconds over 4.304 host seconds. The score changed to 100 and the heart counter from 10 to 11.
- A clean restart without instrumentation read the 133,856-byte native `DRACULA.BIN` and displayed AAB in player 1. Loaded slot 3 and repeated the torch, heart and stairs route with the same score and inventory at 30 FPS.

## Scope

Moved the local disc from `ingame` to `perfect` based on the opening, first playable stage and save checks. Later levels, unlockable games and the full introduction were not tested. No emulator code changed.

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
