# Resume GE work before the next worker message

## Prompts

> Cuando termines optimiza otros juegos. El siguiente crisis core, luego el resto. Quiero que muevas de carpeta los juegos conforme vayan avanzando de compatibilidad

## Problem

The longer Fort Baxter run hit a second bottleneck when facing the hangars. Stores to the first word of alternate VRAM surfaces arrived between submissions of the same list. The CPU waited for a synchronous download of 64 rows even when FINISH was only a few batches away. A 69.71 s trace recorded 527 such downloads and two-second intervals below 28 FPS.

## Change

The GE worker runs its pending continuations when a draw completes. Chains exceeding 8 ms yield to the port. Existing stalled-list checks and byte preservation for partial writes remain active. Moved Vice City Stories from the local slow folder to ingame after verifying gameplay.

## Verification and risks

The new PRIM/transfer/CPU store test reproduced a forced download before the change. The build, 291 unit tests, 15 GE callback and queue cases and 10 transfer, cache and graphics cases passed.

A 2× browser run from the hangar save continued on the motorcycle and on foot. It presented 29.90 FPS over 35.99 s at 99.81% guest speed. One 64-row download remained. Per frame, the worker spent 22.34 ms at the median and 26.74 ms at p95 including synchronous GE waits. A separate warm ride averaged 29.99 FPS. The runs follow different routes and lengths. A cold load still averaged 26.91 over the first 11 seconds including initial compilation. Longer chains with frequent callbacks need more game coverage.

## Execution metadata

- Date: 2026-12-19
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
