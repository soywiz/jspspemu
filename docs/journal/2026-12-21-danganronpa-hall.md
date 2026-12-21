# Danganronpa from the classroom to the entrance hall

## Check

Revisit the Project Zetsubou 1.0 English CHD (NPJH50515) in Chrome at the default 4× with both workers. The [mipmap palette fix](2026-12-20-danganronpa-mip-palettes.md) and [optional directory check](2026-12-20-danganronpa-optional-directory.md) needed coverage beyond the classroom.

## Findings

- Started a new game. Accepting the demo save import offered no data. Declining the import allowed difficulty selection and the prologue. Created a 123 KB native save in NPJH50515DATKG0000.
- The prologue presented 368 frames in 12.30 seconds at 29.9 FPS. All 530 captured channel 1 packets carried samples above silence.
- Saved slot 1 before examining the note, clock, camera and sealed windows. The clock face, lamps and opaque chair backs matched the earlier reference check. All four clues unlocked the exit. A fresh worker restored slot 2 and allowed leaving the room.
- Restored slot 3 in the corridor. Walking past the classrooms presented 74 frames in 2.47 seconds with 148 vblanks and 107 non-silent music packets. A line across the view near the railing moved with its top edge. The route towards the inn led away from the destination. Toggling the map helped locate the double doors in the central hall. Examined them and advanced dialogue over the group portrait.

## Outcome and limits

Moved this local copy from ingame to perfect for the checked route. This pass required no code change. Later chapters, trials and importing existing demo data remain untested.

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
