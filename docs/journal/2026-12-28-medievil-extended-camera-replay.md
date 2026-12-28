# Measure MediEvil camera movement after a cold Wasm restore

## Verification

Replayed Dan's Crypt and the Graveyard from the same isolated slots 4 and 5 used in the [previous 4× retest](2026-12-28-medievil-slow-tier-retest.md). The latest build included the [scalar FPU control change](2026-12-28-wasm-scalar-fpu-control.md). With Chrome, WebGPU, xBRZ textures and normal playback, each window advanced 480 guest vblanks after restoring the state at boot vblank 150. The input sequence added forward and diagonal movement and continued camera turns after the first 120 vblanks.

| Scene and cache | Playback window | Longest vblank interval | Longest interval after vblank 120 |
| --- | ---: | ---: | ---: |
| Crypt, cold | 8.158 s | 116 ms | 22 ms |
| Crypt, warm | 8.031 s | 22 ms | 20 ms |
| Graveyard, cold | 8.227 s | 213 ms | 34 ms |
| Graveyard, warm | 7.993 s | 24 ms | 23 ms |

All four windows presented 478 frames and generated zero JavaScript regions. There were no browser faults or runtime dialogs. The largest cold gaps still ended at the second resumed vblank. The game stays in `5. slow` while those gaps and later levels remain open.

## Compiler trials

- Skipping the full interpreter cycle-boundary handler when the guest clock, host deadline and register hazards allowed it left the cold peak at 217–221 ms in the Graveyard, versus 216–221 ms in the alternating controls. The Crypt peaks were 114–116 ms versus 114–118 ms. The prototype was discarded.
- Adding calls discovered inside an idle-prefetched Wasm region to the bounded prefetch queue increased cold Graveyard compiler requests from 183–187 to 191–196. Cold playback took 2.224–2.228 s versus 2.229–2.233 s on that route. The cold Crypt windows overlapped at approximately 2.16 s. This did not materially reduce the delay or justify the extra compiler work, so the prototype was discarded.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
