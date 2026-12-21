# Verify Fort Baxter and the airport road at 4×

## Question

The previous [Vice City Stories ride](./2026-12-19-vice-city-vector-blocks.md) used 2× and sometimes missed the next draw after FINISH. Recheck the European ULES00502 disc at the current 4× default with both workers and a fresh game.

## Observations

- Started in Spanish, watched the briefing, took the motorcycle, hit a fence and recovered on foot. Loading slot 3 put the rider back on the motorcycle. An early turn led straight into the barracks. Delaying the turn allowed a ride down the road to the watchtower. Opened the pause map, zoomed in, resumed and left through the gate on foot. The radar and the bottom of the instructions stayed visible.
- The ride toward the tower gave 135 frames in 4.500 s, 270 vblanks and 388 non-silent audio packets. Crossing the road outside gave 153 frames in 5.102 s with 439 non-silent packets and 234 full output callbacks over five seconds.
- Reloaded the player and disc, restored slot 5 by the road and ran across it again. The truck moved, the radar updated and the Spanish destination hint appeared. WebGPU presented 209 frames in 7.000 s (29.86 FPS). In 7.005 host seconds the PSP clock advanced 6.984 seconds. All 601 sampled packets carried audio and all 328 output callbacks filled.

## Limits

There was a brief audio gap near the first state save and cutscene skip. The subsequent 12-second dialogue sample had 563 full callbacks and the gap did not recur on the street. This test covers the opening area, vehicles, map and cold state reload. It does not cover the full airport mission, native safehouse saves or later islands. No emulator code change was needed. Moved this disc from ingame to perfect for the tested route.

## Screenshots

Same road, player position and camera at 4× before and after a cold slot 5 restore. The truck has moved slightly during the extra second on the game clock.

![Before, Vice City Stories outside Fort Baxter at the airport road](./images/2026-12-21-vice-city-road-recheck/before.png)

![After, Vice City Stories outside Fort Baxter at the airport road](./images/2026-12-21-vice-city-road-recheck/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

> cuando termine sigue cojn grand theft auto

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
