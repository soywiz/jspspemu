# Verify DiRT 2 arcade driving and profile reload at 4×

## Scope

Revisit ULES01301 after [reducing the reflection copies](./2026-12-20-dirt-2-reflection-addition.md). Check a later part of the track, other cars, collisions, the minimap and both persistence paths in Chrome with both workers.

## Investigation

The track can extend a few pixels outside the circular minimap. Capturing the GE commands ruled out a lost stencil toggle. After the circular sprite the game issues `24000000` before drawing the track with `04030D14` and restores stencil with `24000001` and `DCFFFF02` for the car markers. The scissor spans x 10–89 and y 181–260. This explains the square limit. No extra mask was added. A physical PSP comparison is still open.

## Verification and limits

- Restored the old grid save and drove into the turns. Saw 366 presentations and 726 vblanks in 12.101 s with 12.101 s on the PSP clock. All 261 sampled audio packets had a signal. A separate capture included engine pitch changes under throttle.
- Steering, impacts and recovery on the bank worked. Saved slots 2 and 3. The UI briefly showed 57 FPS near the save. A clean boot restored slot 3, with the timer advancing and normal 30 FPS driving. A separate repeat with another car and dust visible produced 152 presentations, one reflection copy per presentation, no synchronous downloads and 306 vblanks in 5.1 s.
- A cold launch read `ULES01301SUMO/GAMESAVE` and showed the successful load message. Moved the image to perfect for the tested route. I did not finish the three laps or test career mode.

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
