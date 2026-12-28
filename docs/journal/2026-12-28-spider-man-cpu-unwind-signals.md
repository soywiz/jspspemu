# Reuse the CPU scheduler's unwind signals

## Investigation

The Spider-Man 3 combat profile sampled exception construction in both the scheduler yield path and the interrupt return path. These exceptions carry control flow back to the CPU scheduler. Their consumers distinguish a normal yield, a request to resume the current thread, and an interrupt return.

## Change

`CpuState` throws three frozen instances of the existing exception classes. The scheduler still distinguishes the resume flag and the executor still recognizes an interrupt return by type. The three instances capture their stack when they are created. Per-throw stacks are useful for guest faults, which have separate exception paths.

## Verification

- The regression constructs a CPU state and checks the class, flag, and identity of repeated signals. The original implementation failed the identity assertion.
- In the first alternating Chromium comparison, the signals alone reduced the first-load median from 2,850 to 2,768 ms and the reload median from 2,598 to 2,515 ms. The repeat measured 2,804 and 2,509 ms for the control, 2,711 ms for the signal-only first load, and 2,446 ms for the one matched signal-only reload. The matching windows produced 378 enqueues, 156 presentations, and the same final image at 4× and xBRZ.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
