# Trace the next CPU read after MediEvil advances the GE

## Problem

The [restore display fix](2026-12-19-medievil-restore-display.md) still works in Dan's Crypt, but the resource thread spent about 400 ms per second inside synchronous GE calls. I checked whether accepting the stall update during decoding could overlap this delay with CPU work.

## Experiment and finding

At 2× from isolated slot 4, the CPU enqueued a list stalled at its start and then advanced by 16 and 8 bytes. The second update waited for the GE to decode the first part. Roughly every other frame the next access was a 16-bit CPU read of depth at `0x0415a040`, within 0.05 ms of the second reply.

A temporary build examined the pending shared update after 128 GE instructions and acknowledged a forward advance for the active list. The measurements below cover guest seconds 648–658 with no input. Times include waiting for the worker and are normalized per second of host time.

| Build | Stall updates | VRAM access | Presented FPS |
| --- | ---: | ---: | ---: |
| `be02dee4` | 128.0 ms | 271.1 ms | 28.88 |
| Earlier acknowledgement | 24.4 ms | 366.2 ms | 29.42 |

Most of the delay moved into the next read. Dropped the extra polling and acknowledgement path. Reading an older depth value to avoid that wait could change visibility.

## Verification and limits

Presentations 10, 32, 55, 155 and 270 matched the preceding [vertex block test](2026-12-20-medievil-vertex-blocks.md) and the temporary polling build pixel for pixel. Restored the production build, reloaded slot 4, walked through the door and crossed the next room at 27–29 FPS. The game remains in the slow folder. A warm stationary interval reached about 48% emulated speed. Later levels are untested.

## Execution metadata

- Date: 2026-12-20
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
