# Deliver GE interrupts at CPU scheduling boundaries

## Problem

The CPU worker could postpone a FINISH port message while running guest code. The GE could not begin the next list until the previous callback returned. The 95th percentile of interrupt round trips was about 20 ms on the Fort Baxter motorcycle route.

## Change

The GE publishes the outstanding callback in shared memory before sending a wakeup. The CPU polls at interrupt dispatch boundaries. The idle port path claims the same sequence, so a late message cannot invoke a callback twice or acknowledge the next one. Completion still publishes guest VRAM stores. The host hook is kept outside saved state and detached on reset.

## Verification

A new test failed before the change. It exercises disabled interrupts, an early poll, a stale wakeup and idle delivery through separate views of the mailbox. Build, 290 unit tests and 15 PSP GE callback, queue and signal cases passed.

At 2×, warm rides reached 30.01 and 29.99 FPS. The 95th percentile interrupt time fell below 4 ms and CPU utilization was 62–64% of one worker. The cold ride averaged 26.76 FPS. A longer ride averaged 29.78 FPS over 69.71 seconds, with a dip near the hangars. The trace showed 527 synchronous 64-row downloads there when CPU stores arrived mid-list. Timing-sensitive games using callback-driven stalls remain a regression risk.

## Execution metadata

- Date: 2026-12-19
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
