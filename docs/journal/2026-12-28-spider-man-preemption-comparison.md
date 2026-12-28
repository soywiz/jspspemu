# Compare interrupt-resume preemption checks in Spider-Man 3

## Investigation

After the [Wasm clock and unwind changes](2026-12-28-spider-man-wasm-lazy-cycle-budget.md), a targeted trace instrumented suspend, resume and scheduler activity for the European combat checkpoint. The two observed windows made about 250,000 and 262,000 calls to each interrupt syscall. The corresponding preemption checks returned true seven and nine times. Seven threads were visible during the sampled windows. The trace changed the enqueue and presentation counts, so it measured call frequency only.

I compared calling `rescheduleAfterWake` only when the check requests preemption, testing priority before inspecting thread status in an indexed traversal, and combining both. Each version kept the current deadline and callback checks, interrupt delivery and the order in which the thread list was visited. The prototype worker used the published halfword emitter on the same pinned runtime as the [comparison control](2026-12-28-spider-man-wasm-halfword-loads.md).

## Verification

Chrome with WebGPU used the same slot 1 combat replay at 4× with xBRZ. The table counts only windows with 378 enqueues, 156 presentations including the lead-in, and matching final image bytes. Results in the table are medians, with the matched sample count in parentheses.

| Variant | First load | Reload |
| --- | ---: | ---: |
| Control | 2,847 ms (2) | 2,449 ms (1) |
| Skip the empty reschedule | 2,899 ms (1) | 2,588 ms (2) |
| Check priority first | 2,839 ms (3) | No matched window |
| Both | 2,814 ms (1) | No matched window |

Ten of 24 windows matched. The first-load difference for the priority check was eight milliseconds, within the variation across launches. The combined path had only one matched window, and the empty-reschedule path had higher times on both loads. Neither scheduler prototype reached the evidence required for a runtime change. The earlier CPU profile also attributed 23 ms of exclusive samples to checking cycle boundaries after linked Wasm dispatch, a separate path from the preemption check.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
