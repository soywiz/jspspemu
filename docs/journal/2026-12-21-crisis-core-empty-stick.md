# Crisis Core selects Load before looking for saves

## Question

The Spanish title screen for ULES01048 starts with Cargar partida highlighted. A previous [empty-card check for Phantasia](./2026-12-20-phantasia-empty-stick.md) saw the game request a list before displaying its menu. Does Crisis Core get a false positive from our savedata list?

## Verification

The regular profile contained other titles. I repeated the test in a fresh Chrome context with its own empty storage. Traced file opens, stat calls, directory opens, device control and savedata requests in the emulation worker. An initial run confirmed too early in the fade. On the repeat I used Start without any directional input and waited for the menu before pressing Cross.

Before confirmation there were two disc stat calls, three disc or UMD opens and one `fatms0:` request. Command `0x02415821` registers a card insertion and removal callback in `src/hle/vfs/vfs_ms.ts`. There was no directory open, card file lookup or savedata request. After Cross the next call was `sceUtilitySavedataInitStart` with mode 4 (LISTLOAD). It displayed the empty slot message. The normal profile also showed no matching saves.

## Decision and limits

Keep the game's default. A false positive in LIST cannot explain this selection because the game never made that call. This trace only covers the tested build and an inserted card. It does not establish how other titles choose their default.

## Screenshots

Same fresh browser context, first at the menu and then after pressing Cross. These show consecutive steps of the test with no code change.

![Crisis Core with Cargar partida highlighted on the title screen](./images/2026-12-21-crisis-core-empty-stick/before.png)

![PSP Load dialog with no data after Cross](./images/2026-12-21-crisis-core-empty-stick/after.png)

## Prompts

> Hay juegos que señeccionan por defecto cargar en vez de juego nuevo y me da la sensación de que hay algo mal en detectar si hay partida nueva en algunos juegos

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
