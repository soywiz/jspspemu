# Follow the Toy Story 3 train past the first roof

## Scope

Extend the [train tutorial check](2026-12-20-toy-story-train.md) on the European v2.00 release with Spanish selected. Used Chrome with 4× rendering, two workers and JavaScript. Kept checkpoints in all five emulator slots.

## Route and measurements

- Started from the disc. The black transitions after the opening and adventure book cleared on their own. The first three slots cover the bedroom, Recreo Oeste in the book and the playable train.
- Collected the first star on the balcony. The renderer presented 82 frames in 2.73 seconds with 164 vblanks. Both active sound channels delivered 984 full callbacks in a separate 21-second window with no drops. A brief gap coincided with taking an earlier snapshot, so exclude saving from the continuous playback result.
- Entered through the side door, jumped through the carriage, broke blocks with Square and climbed with Circle. Saved slot 4 on the roof. After the camera moved above the train, running to the next carriage presented 95 frames in 3.15 seconds with 189 vblanks.
- Stored slot 5 in the second passenger carriage. A fresh player without measurement hooks loaded it from disk, showed all five slots, reached six stars on the next roof and then nine stars and one barrel beside the next ladder.

## Outcome

Moved the local disc from ingame to perfect for this route. No emulator change was necessary. The full level, the game's own end-of-level save and the English version remain untested.

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
