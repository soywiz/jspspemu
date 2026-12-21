# Dead or Alive Paradise first day at 4×

## Scope

Repeat the [2× volleyball check](2026-12-20-paradise-volleyball.md) at the new 4× default with the European ULES01416 release, both workers and a fresh game profile. Include the end of the match and a disk restore.

## Findings

- Created the native profile. The conversation progressed through the pool to the sports shop. During the tutorial the renderer presented 145 frames in 4.85 seconds. Music and speech both had non-silent samples.
- The shop initially refused to let the player leave. Accepting the first item, opening the inventory with Square and completing the gift tutorial allowed the map to advance. Played through daytime to the evening volleyball lesson. Kept checkpoints at the shop tutorial, the evening map and the match.
- Used Cross and Circle during play. The game presented 387 frames in 12.90 seconds, or 29.99 FPS, with 773 vblanks. The scoreboard reached 0–3 and then match point at 0–6. After the match the autosave indicator appeared and the game advanced to the hotel.
- On a fresh launch the initial attempt to load slot 3 was too early while startup UI still had control. Excluded that sample. After confirming the load status the score reached 1–2. Measured 272 frames in 9.10 seconds at 29.88 FPS with 546 vblanks and active PCM on both channels.

## Outcome

Moved the local disc from ingame to perfect for the first day and volleyball checks. No change to the emulator was needed. Further days, other activities and network features remain unverified.

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
