# Measure separate Wasm continuation regions in MediEvil

## Investigation

The [previous trial](2026-12-28-wasm-resume-entry-trial.md) extended decoded regions or speculated from saved return registers. This trial left region boundaries in place. It added the address after a terminal JAL or linking JALR delay slot to the existing bounded idle compiler queue. A second variant queued the sequential address after a standalone syscall. An indirect JR uses the register value captured on execution, and a guest BREAK or ERET has no sequential continuation to predict.

## Verification

Replayed slots 4 and 5 in fresh Chrome workers with the dedicated Wasm backend, 4× rendering and xBRZ textures. Restored at boot vblank 150 and applied the same inputs per scene. Measured from the first resumed vblank to vblank 120. Every run presented 118 frames during this window and generated zero JavaScript regions.

| Scene and trial | Cold window | Longest vblank interval | Runs |
| --- | ---: | ---: | ---: |
| Dan's Crypt, control | 2.216–2.243 s | 114–118 ms | 2 |
| Dan's Crypt, call continuations | 2.233–2.234 s | 113–118 ms | 2 |
| Dan's Crypt, standalone syscalls | 2.219–2.233 s | 114–115 ms | 2 |
| Dan's Crypt, both | 2.222–2.257 s | 112–117 ms | 2 |
| Graveyard, control | 2.241–2.248 s | 211–217 ms | 3 |
| Graveyard, call continuations | 2.246–2.249 s | 210–217 ms | 3 |

Call speculation added 130–134 candidate entries in the Crypt and 48–51 in the Graveyard. Their Wasm modules were installed by the end of the window. This count includes entries the guest may have requested before installation. The standalone syscall variant added no distinct candidates in the Crypt. Whole restore times also overlapped between the control and call-only variant in both scenes.

The trial did not improve cold replay time or the worst vblank interval consistently. The player retains its current compilation policy. Indirect return prediction and debugger stops were outside the benchmark.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
