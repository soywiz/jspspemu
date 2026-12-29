# Isolate syscall timing in the ATRAC scheduling fixture

## Problem

Full Wasm runs repeatedly reported a 50–90% lower-priority CPU share for the second mono ATRAC decode in `threads/scheduling/callcosts`. The PSP capture reports over 90%. Both report a successful decode lasting about 700 µs. The same mismatch appeared in earlier JavaScript and Wasm runs. [Earlier integration measurements](2026-12-28-hle-integration-796ca1dd.md)

## Investigation

The fixture tries each syscall three times and keeps the first strictly shortest sample. A probe traced the guest clock, the vblank timer and the lower-priority thread's execution intervals on five Wasm runs. All five runs selected the first mono second-frame decode, which occupied 700 µs and crossed a VBlank. Its probe ran for 626.8 µs, about 89.5% of the interval. The next two attempts took 700 and 701 µs after integer clock conversion and gave the probe 689.8 µs each, about 98.5%. The second attempt tied the first in elapsed time, so it did not replace it. The VBlank's 63 µs interrupt cost explains the difference in probe time.

## Change

Use the integration runner's existing VBlank isolation for the `callcosts` fixture so it measures syscall costs independently of the display phase. The integration runner compares the full guest output with the original PSP capture. [PSP timing fixture](../../data/pspautotests-disabled/tests/threads/scheduling/callcosts.c)

## Verification

- The instrumented fixture reproduced the original failure in five runs. With VBlank isolated, strict comparison against the same PSP capture passed in three runs each on Wasm, the interpreter and the JavaScript dynarec.
- The production test runner passed `callcosts`, `alarmcosts`, `vblankwake`, `preemptuser`, `terminate` and `termsuspended` on both Wasm and the interpreter. The VBlank test continues to exercise normal display timing.

## Execution metadata

- Date: 2026-12-29
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
