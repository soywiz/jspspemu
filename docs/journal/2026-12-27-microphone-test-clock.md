# Drain due timers in the microphone disconnect test

The microphone disconnect regression intermittently inspected the buffer while its capture completion was still queued. It advanced the guest clock and called `runDue()` once. The clock runs one due callback per call, so a separate guest wake could consume that call.

The fixture now schedules an earlier wake and drains all due timers before comparing the captured samples to silence. The isolated test failed with the earlier wake and a single `runDue()` call. Both microphone cases passed after draining the due queue.

## Execution metadata

- Date 2026-12-27
- Provider OpenAI
- Model Unavailable (not exposed by runtime)
