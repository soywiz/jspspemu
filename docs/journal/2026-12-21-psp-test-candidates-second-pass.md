# Follow-up compatibility checks for the next PSP discs

## Problem

The [earlier list](./2026-12-20-ppsspp-test-candidates.md) is represented in the current local collection. Ten additional discs appeared under `@untested` during the review. Some exercise related graphics paths. A title screen alone will miss many of the likely regressions.

## Checks to run

I checked the filenames against the local compatibility folders and inspected PPSSPP's [compatibility settings at cde820ca](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/assets/compat.ini). The settings guide which scenes to inspect. They do not establish that the same problems exist in this emulator.

| Disc | First useful check |
| --- | --- |
| The 3rd Birthday | Follow a cold boot through the opening film to a live encounter. Change the character under player control, then try saving and reloading. |
| DJMax Portable 2 | Start a song, listen for dropouts and replay it after a cold launch. PPSSPP [flags UMD timing](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/assets/compat.ini#L870-L881) for several Korean releases. |
| Dissidia 012 Final Fantasy | Check translucent effects, HUD and movement through the first battle and the results transition. |
| Grand Theft Auto Liberty City Stories | Walk and drive through a block boundary. Check the map and [sprite edges](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/assets/compat.ini#L2191-L2199) at 1× and 4×. |
| Jeanne d’Arc | Measure elapsed guest time during dialogue and the first turn. PPSSPP documents a [timing issue](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/assets/compat.ini#L2447-L2448). |
| Manhunt 2 | Check the first playable transition, image effects and audio after a restore. |
| Metal Gear Acid 2 | Compare the game board with card and menu overlays. Check the end of a turn. |
| Midnight Club 3 DUB Edition | Time a race after garage selection. Compare the countdown and HUD to wall time. PPSSPP [caps this game at 30 FPS](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/assets/compat.ini#L2416-L2422). |
| Pursuit Force Extreme Justice | Try a vehicle jump and a crash, then restart the event. |
| Test Drive Unlimited | Inspect the first route at different scales and log [transfer-created targets](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/assets/compat.ini#L629-L635) and [depth](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/assets/compat.ini#L1278-L1284). |

## Additional candidates

A second filename check did not find Ace Combat X (long sight lines), Rock Band Unplugged (audio and input), Final Fantasy Type-0 (disc change), Syphon Filter Logan’s Shadow (water and [palette freshness](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/assets/compat.ini#L1915-L1919)) or Grand Theft Auto Chinatown Wars (city streaming and save timing). Filenames can be misleading. Verify each disc ID on boot and record observed results separately. No compatibility classification changed in this inventory.

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

> qué mas juegos probarías?

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
