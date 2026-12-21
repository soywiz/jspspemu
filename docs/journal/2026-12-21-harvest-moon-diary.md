# Verify the diary and character selection in Harvest Moon Boy & Girl

## Question

The [earlier Boy route](./2026-12-20-boy-and-girl-farm.md) reached the yard. Continue was highlighted even with no matching save. Does the game get a false match, and can it distinguish an ordinary diary from an emulator checkpoint?

## Boy route

In Chrome with both workers at 4×, started the US disc (ULUS10142), selected Boy and accepted Continue without directional input. The PSP picker correctly reported no saved data. Cancelled, confirmed the abort, explicitly chose New Game and created AB. In the mayor scene the GPU presented 525 frames in 17.502 seconds with no synchronous readbacks. The childhood sequence sometimes used sixteen 1280 × 960 GPU copies per frame. A 16 s sample there presented 472 frames with 959 vblanks. There was a brief audio gap on channel 2 during a transition. A later eight-second sample delivered 375 full callbacks on both active channels.

Saved emulator slot 1 on Monday 2 at 06:00, walked over to the blue book beside the bed, chose to make a diary entry and slept. The PSP selector reported 62 KB for Year 1, Spring 3. Reopened the disc and selected Boy again. A worker trace recorded only disc I/O before Continue was highlighted. The first savedata request (mode 4, LISTLOAD) came after Cross. Loaded the sole entry, including a 32,784-byte DATA.BIN in `ULUS10142BOY0000`. It returned to Tuesday 3, 06:00. Restoring slot 1 instead returned to Monday 2. Heard footsteps and music on separate PCM channels during the walk, exited the house and got the mayor's greeting for AB.

## Girl route and decision

Pressing Down too early during the title fade launched Boy again. Waited for the visible launcher selection and checked the loaded path. Girl starts `hmGirl.prx`, distinct from `hmpsp.prx`. With the Boy save still present, the launcher and Girl title accessed only the disc before confirmation. The first LISTLOAD correctly found no matching entry. There is no reason to force the title menu to a different choice.

Started a new Girl game, watched the beach scene, advanced through the shipboard conversation and reached the bar. The ship sequence presented 479 frames in 16.001 s with 959 vblanks. The Girl slot picker had no Boy checkpoint. Saved Girl slot 2 on deck and restored it from the bar. The two files on the same Memory Stick have the same disc ID and different executable digests. The resumed sequence presented 339 frames in 11.301 s and both active channels delivered all 328 callbacks in the last seven seconds.

Moved the disc from `ingame` to `perfect` based on these checks. This covers the Boy farm and the opening of the Girl route. The Girl diary, animal exchange and later seasons have not been tested. No emulator code changed.

## Screenshots

Year 1, Spring 3 at 06:00, before closing the original tab and after loading the diary from a new boot at 4×.

![Before, the farmhouse on Tuesday 3 at 06:00](./images/2026-12-21-harvest-moon-diary/before.png)

![After, the farmhouse on Tuesday 3 at 06:00](./images/2026-12-21-harvest-moon-diary/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
