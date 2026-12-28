# Measure Wasm compiler handoffs in MediEvil Resurrection

## Investigation

Compare alternative compiler handoffs against the existing split-worker Wasm player at 4×. The browser replay used the Crypt and Graveyard checkpoints from the [slow-tier retest](2026-12-28-medievil-slow-tier-retest.md). The replay advances 120 guest vblanks after restoring the state, and the timing starts at the first one. Compare runs with the same number of presentations.

## Measurements

| Trial | Graveyard cold replay | Longest interval between guest vblanks |
| --- | ---: | ---: |
| Existing worker controls | 2,326–2,340 ms | 279–288 ms |
| Shared ready counter checked by the scheduler | 2,322 ms | 278 ms |
| Shared ready counter checked at CPU slice boundaries | 2,299–2,312 ms | 275–279 ms |
| Shared ready counter in place of the host interval check, one run | 2,299 ms | 272 ms |

All four rows presented 118 frames. Warm Graveyard replays took about 1,986 ms with the existing worker and with the slice check. The Crypt slice-check trial presented one fewer frame than its controls. Exclude that trial from the speed comparison.

Compiling synchronously in the dedicated compiler worker gave 2,195–2,203 ms in the Crypt versus 2,193–2,203 ms for the matching controls. The Graveyard variants took 2,268–2,295 ms with the synchronous worker and 2,262 ms for the control with the same presentation count. The synchronous worker also had longer peak intervals in that comparison.

## Outcome

The ready counter changed cold replay time by tens of milliseconds and left the largest delay in place. Synchronous worker compilation showed no repeatable gain. The prototypes were discarded. A separate recent play session was reported to have no noticeable cold-start hitching. Treat the two automated checkpoints as coverage for their specific routes.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
