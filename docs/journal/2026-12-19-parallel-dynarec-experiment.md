# Test background dynarec generation in Tekken

## Problem

The split-worker player could sustain the game's 60 FPS cadence with warm CPU code. A cold Arcade restore still took several seconds to reach that pace. The question was whether a third worker could do part of dynarec compilation in advance.

## Experiment

The prototype sent guest entry addresses through a bounded FIFO. The compiler worker read instructions from shared PSP RAM and returned JavaScript source, guest instruction words, and branch-target descriptors. The CPU worker validated the instruction words, resolved the target descriptors in its own instruction cache, and turned the source into a callable function. On a miss, the CPU generated the function on demand. A second prototype queued addresses recorded during a previous replay of the same save.

## Verification

The same Arcade slot ran at 2× with separate CPU and GE workers. Measurements covered 18 seconds from the restore. An initial control gave 53.0 FPS. Wider regions gave 55.61 FPS in the next run, but a repeated control gave the same 55.61 FPS. Shorter regions, keeping direct calls within regions, and following already-linked jump wrappers also stayed within the control's observed range.

| Browser build | Average presented FPS |
| --- | ---: |
| Repeated control | 55.50–55.61 |
| Speculative FIFO | 54.39 |
| FIFO using a previous replay's entry addresses | 55.94 |

Between the first and last telemetry samples around the combat window, the speculative FIFO supplied 56 of 2,637 compiled entries before the CPU needed them. The recorded-profile worker prepared over 4,000 entries before and during the replay. Its final stage still ran in the CPU worker, and the throughput difference was too small to separate from run-to-run variation. Neither compiler experiment entered the product build.

## Execution metadata

- Date: 2026-12-19
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)

## Prompts

1. `y si un worker separado va creando funciones dynarec en paralelo mientras se ejecuta con un FIFO o similar?`
