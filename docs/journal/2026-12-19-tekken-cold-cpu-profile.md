# Profile the CPU and GE during a cold Tekken Arcade restore

## Problem

The split-worker player averaged 59.84 FPS once the same Arcade fight was warm. Restoring that fight into a fresh browser session still took several seconds to reach the game's usual cadence.

## Findings

The benchmark loaded the European v2.00 Arcade save into the JavaScript dynarec at 2× with separate CPU and GE workers. It counted newly presented frames every 250 milliseconds for 18 seconds after the player reported the restore. The first 500 milliseconds usually contained no new frames. Reference runs in the in-app browser averaged 53.55–55.83 FPS over 18 seconds and 38.75–41.75 FPS over the first four seconds.

From seconds one through nine in the instrumented reference, the CPU worker spent about 978 ms per second inside the scheduler. The main guest thread accounted for 955 ms of that wall time, including possible host descheduling. Host-only GE waits accounted for about 9.5 ms per second. Synchronous GE calls took about 6.6 ms per second. The GE worker spent about 9 ms per draw on average, with about 0.45 ms assembling the transferred batches.

A separate Chrome CPU trace attributed about 350 ms of inclusive samples during the first second of the restore to dynarec function generation. Executing a newly created function can also include host compilation. Between seconds three and seven, CPU memory address translation accounted for about 254 ms of inclusive samples. The trace overhead lowered throughput and its FPS was excluded from the reference range.

## Verification

| Diagnostic build | Average presented FPS over 18 seconds |
| --- | ---: |
| Reference, repeated runs | 53.55–55.83 |
| Host deadline checked every 8,192 or 32,768 cycles | 55.66 / 56.17 |
| Simplified scalar floating-point operations | 55.77 |
| Interpret the first one or two visits to a PC | 55.05 / 55.39 |
| Replace the compiled entry method on first use, with implicit or explicit clock argument | 51.11 / 55.39 |
| Generate a top-level function and bind its arguments | 54.72 |
| Reuse one implementation for short syscall trampolines | 54.78 |
| Skip cached RAM bookkeeping for reads, or for reads and writes | 52.83 / 55.77 |
| Generate a top-level function and pass its arguments as the receiver | 49.66 |
| Wrap generated nested functions in parentheses to test eager parsing | 55.39 |

The larger host deadline interval was within 0.34 FPS of the adjacent reference. Interpreting cold entries reduced the amount of emitted code but lost the savings during execution. The RAM diagnostic still displayed the fight with the cache bypassed, but cache tracking is required for guest-visible behavior and the measured gain was within the reference range. These were temporary builds. The production emulator remains the measured reference. Timing a normal Arcade transition separately will distinguish the cost of a cold restore from the startup work players see before a round.

## Normal Arcade entry

Booted from disc, selected Lili in Arcade on Normal, and played the opening round against Steve through the knockout. The telemetry recorded 1,138 presented frames in a 19.0-second interval of active fighting, averaging 59.90 FPS. The PSP clock advanced 19.0 seconds in the same interval. The opening character introductions ran around 30 FPS. The restore slowdown was absent in this normal match entry, which had time to execute game code before the fight.

## Execution metadata

- Date: 2026-12-19
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
