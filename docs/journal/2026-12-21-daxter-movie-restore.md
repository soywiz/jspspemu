# Daxter opening movie, Spanish hints and second cutscene

## Purpose

Check that the [legacy MPEG layout](2026-12-20-daxter-legacy-mpeg.md) still works through a save in the middle of the opening video and the subsequent transition back into gameplay. Tested UCES00044 at 4× with both workers and the JavaScript backend.

## Results

- Selected New Game, saved in the empty fifth native slot (DATA04), toggled Spanish subtitles and made emulator state 1 during the opening film. A fresh worker restored the same line and continued playing with 103 of 103 non-silent audio packets in the following 4.75 seconds.
- Counting only WebGPU presentations returned zero during parts of the film. The player also uses its 2D canvas. Sampling the visible canvas gave 228 distinct changes in 7.56 seconds before the restore and 248 in 8.26 seconds after it, without alternating old frames.
- Let the film finish. The street displayed the Spanish movement hint and pause menu instead of the missing string marker. A temporary VRAM profiler left an own function property on the memory object, which made one save session-only. Removing the probe completely restored the original prototype lookup and writing slot 2 succeeded.
- Loaded slot 2 from disk in an unmodified new player session. Walked through the light, entered the shop and reached the next subtitled movie at 30 FPS. Moved this disc from ingame to perfect for this route. No production code change was necessary.

## Remaining scope

A mixed presentation interval included 300 synchronous 512×544 reads in 11.1 seconds. Guest time advanced by 11.09 seconds. Any optimization needs to preserve CPU video frames and GE subtitle overlays across display swaps. Later missions and additional locales were not covered.

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

> y el daxter saca text not found en ingame

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
