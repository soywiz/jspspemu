# Bound deferred WebGPU work by presentation and upload size

## Problem

The Attica fight submits roughly 23 passes per image. Waiting on the previous group of eight interrupted the GE multiple times during one image. With the faster experimental CPU the GE spent 279 ms/s resolving those waits and managed 28.1 flips/s.

## Change

In fast mode with deferred readback and separate presentation, request a queue fence on the first submit after the presentation count advances, after 32 submissions, or after 8 MiB uploaded, whichever comes first. Keep the existing previous-group wait, immediate readback synchronization and eight-submit limit elsewhere.

## Verification

The new test observed three premature fences before the change. The build, 270 unit tests and the same five GPU cases as the channel-mask change passed. In a twelve-second sample the experimental CPU reached 37.6 flips/s with 22 ms/s in queue waits. The default JavaScript CPU managed 24.2 flips/s with 919 ms/s on the guest main thread. The workload varies with enemy movement.

A cold recording had 164 ordered presentations and temporarily used RAM from 231 to 487 ms during restore. Repeating after the transition yielded 209 ordered presentations with no RAM fallback or reversed frames over eight seconds. Longer queues can increase latency on slower GPUs. The upload cap and presentation limit bound the added work.

## Execution metadata

- Date: 2026-12-19
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
