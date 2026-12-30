# Service guest timers while stepping Matching callbacks in tests

## Problem

After the Wasm fallthrough change, a full unit run failed intermittently in the Ad Hoc Matching callback test. Isolated runs using its parent commit reproduced the same failure on the interpreter and on Wasm. In a failed trace the event thread was still inside the callback with an overdue guest timer at the head of the queue.

The fixture pauses the normal thread dispatcher and steps the event thread directly. The normal dispatcher services expired timers before another CPU slice. The fixture omitted that step, so an expired timer could cause repeated cycle-boundary yields while the event thread was still runnable.

## Change and verification

Service due guest timers before manually stepping the event thread. Queue a timer immediately before draining the Accept and Complete callbacks, and check its delivery alongside the existing callback order and packet lifetime assertions. This changes the test fixture only.

The seeded timer failed on JavaScript, the interpreter and Wasm before the fixture fix. After the fix, five isolated runs passed all 27 Ad Hoc socket cases each, and the full unit suite passed all 1,663 cases.

## Execution metadata

- Date `2026-12-30`
- Provider OpenAI
- Model `Unavailable (not exposed by runtime)`
