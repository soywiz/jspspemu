# Verify Gundam Battle Chronicle campaign progress at 4×

## Checks

Revisited the [post-battle timing question](./2026-12-20-gundam-battle-chronicle-results.md) with the Japanese disc and a new E.F.S.F. profile in worker Chrome. Won Twilight Islands with 29,280 points, rank A, and two mission unlocks. The result screen returned to the mission selector. Saved through the game's menu and restarted the player. Continue read the 255,400-byte DATA.BIN in ULJS00122000. The selector opens on Training. Switching to 0079 with R showed the rank and both missions again.

- Replayed the first fight from slot 2. In 12.01 seconds the guest requested 360 swaps across 720 vblanks. The GPU showed all 360. The two continuous channels each filled 562 callbacks and their separate PCM samples contained effects and music. A third channel carried intermittent sounds.
- The [shifted strip change](./2026-12-21-ge-shifted-color-depth.md) removed the readbacks found on entering Belfast in the Rain. Recorded another 360 images in 12.02 s through the first enemy alert, then 239 in 8.005 s targeting the Zaku Cannon. Neither sample downloaded a framebuffer.
- One slot 3 attempt during profiling showed an incompatible state error. The same file loaded on retry, through three successive round trips between slots 2 and 3, and after another measured battle. A cold launch with instrumentation disabled loaded the native profile, then slots 2, 3 and 4 in order. The original error had no stack trace and remains unexplained. No state validation was relaxed.

## Scope

Classified the local disc as `perfect` for the campaign segments above. Later missions, multiplayer and extended play remain untested. This entry records a compatibility check only.

## Screenshots

The 0079 map before saving and after restarting from the native Memory Stick file, with the same mission selected. The markers pulse independently of the rank display.

![Before, Gundam Battle Chronicle 0079 selector with rank A and two unlocked missions](./images/2026-12-21-gundam-campaign-recheck/before.png)

![After, Gundam Battle Chronicle 0079 selector with rank A and two unlocked missions](./images/2026-12-21-gundam-campaign-recheck/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
