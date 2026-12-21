# Retest Breath of Fire III on the upper bridges at 4×

## Question

The [earlier test](2026-12-19-breath-of-fire-iii-mine.md) reached the purple crystals at 2×. Check the European release again with the current defaults and restore the field state in a new player.

## Verification

- Started New Game in Chrome with both workers, entered a short name and selected fast messages. In the opening crystal sequence WebGPU presented 138 frames in 4.602 seconds at 1920×1088, with 276 vblanks.
- Watched the battle with Gary and Mogu and the Whelp Breath sequence. Saved to slot 1 after the battle and walked down toward the miners. The miners block that route. Walking right and following the bends northeast, northwest and southwest reached the upper level.
- The upper bridge showed 155 frames in 5.151 seconds. The guest advanced 5.156 seconds and every one of the 222 audio packets sampled carried signal. A short sample of the mine music was continuous.
- Restarted from disc without the measurement hooks, loaded slot 1 and held Right for two seconds. The dragon reached the same corner by the purple crystals, and the camera and animation resumed at 30 FPS.

## Scope

Moved the local disc from `ingame` to `perfect` based on the opening, combat and exploration checks. The native save system and later maps were not exercised. No emulator code changed.

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
