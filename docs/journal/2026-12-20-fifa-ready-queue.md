# Avoid rescheduling a lone thread on queue rotation

## Problem and change

FIFA 14 called `sceKernelRotateThreadReadyQueue` while waiting for the next update in Quick Match. The thread manager threw a CPU break on every call, then immediately resumed the caller. Jpcsp's `ThreadManForUser.java` at `00ac4d6d` only rotates when a matching ready thread exists.

Keep the current CPU slice for a rotation of the caller's own priority when no other eligible thread or scheduler work needs it. The check covers equal and higher priorities, handoffs, deadlines, callbacks, interrupts and the external GE mailbox. The syscall still spends guest cycles. Other priorities use the existing rotation path. Keeping the decision outside the queue mutation also leaves rotations after kernel busy work alone.

## Verification

Restored the Osasuna–Athletic kickoff in test slot 3. Five samples with scheduler instrumentation went from roughly 17 FPS to 26.6–26.9 FPS. Main thread entries fell from about 87,000 to 671 per second. The GPU wait stayed around 5 ms per second.

The peerless cases threw CPU breaks before the fix. All 359 unit tests passed. The 53 PSP thread, callback and scheduling tests passed together on repeat. One earlier run and one of three isolated checks of `threads/scheduling/callcosts` reported a different spin-share bucket for the second ATRAC decode. The duration stayed at 700 microseconds. The [earlier timing investigation](2026-12-19-tekken-arcade-round-timing.md) also recorded intermittent results. No reference output was changed.

## Risks

A new source of scheduling work must be checked before the caller can continue. Timing variability in the ATRAC probe remains unresolved.

## Execution metadata

- Date: 2026-12-20
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
