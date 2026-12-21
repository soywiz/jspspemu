# Retest Burnout Dominator at 4× after the snapshot and storage changes

## Verification

Loaded the original European profile through Cargar perfil after a cold launch. The game acknowledged the 82 KB save and returned to the World Tour menu. Slots 2 and 4 from before the [storage upgrade](./2026-12-21-indexeddb-fat-aliases.md) loaded. Resumed from slot 5 in a fresh player and drove through the sunlit bend. The road, HUD and lens flare remained visible. Separate short PCM checks contained music on channel 1 and engine sounds on channel 2.

Restored slot 2 in Chrome with JavaScript and both workers after [expanding the snapshot pool](./2026-12-21-burnout-snapshot-pool.md). Held Cross and R for 16 seconds and then sampled another ten seconds with Cross. WebGPU presented at 1920×1088.

| Run | First interval | Second interval |
| --- | ---: | ---: |
| Concurrent PSP test run | 29.46 FPS | 28.90 FPS |
| Fresh workers after tests exited | 29.31 FPS | 29.10 FPS |
| Repeated on the same workers | 29.81 FPS | 29.60 FPS |

Background tests did not explain the shortfall. In the repeated run, 26.014 seconds of host time advanced the guest by 25.825 seconds.

## Scope

Classified the local disc as `perfect` based on the opening event, sound, loading and driving checks. This means near full speed in the sampled event. There are occasional slower frames and a small palette readback remains. Later races, multiplayer and optional downloadable content have not been tested. No emulator code changed in this step.

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
