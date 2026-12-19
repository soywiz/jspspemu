# Cancel obsolete host wakeups when the first guest timer disappears

## Problem

The MPEG stream round trip intermittently reached a Node timer through `memory.wordMmio.clock.idleTimer`. It failed on internal symbols or an unregistered callback. Retrying the identical Wasm test run passed, which suggested host timing. Scheduling a one-second guest alarm, entering idle and immediately cancelling it reproduced the failure consistently. The obsolete host callback could still advance the clock to the cancelled deadline.

## Change

When cancelling the earliest alarm during idle, account for elapsed time before removing the alarm, clear its host timeout and use the same wakeup logic as scheduling. Leave later cancellations alone. The empty queue stays idle without a timeout.

The MPEG fixture calls the serializer directly. Leave idle on both sides, as the normal save and load path does. Measure polling charges in whole CPU cycles because the initial host wait can now place the guest clock at a nonzero offset. The first run exposed a difference of about 5e-15 microseconds when subtracting two floating-point timestamps. The charge still has to be exactly 2,170 cycles.

## Verification

- With a simulated clock the original code failed to cancel the first wakeup. The regression checks that cancelling a later timer leaves the wakeup untouched, that the next alarm has 27 ms remaining after 3 ms, and that cancelling the last alarm clears the timeout.
- In the production player I loaded the older MediEvil movie from isolated slot 2, saved into the empty test slot 5 during playback and reopened it after a full page load. The movie continued at 30 FPS. This checks video progress and persistence, not audio synchronization.
- Build, 317 unit tests, server checks and 32 PSP alarm, virtual timer and display tests passed with both the default CPU and interpreter. Host scheduling under throttled background tabs remains unmeasured.

## Execution metadata

- Date: 2026-12-20
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
