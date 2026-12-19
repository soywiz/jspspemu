# Measure Tekken Arcade through the knockout

## Problem

The split-worker player sustained about 60 FPS over warm 16-second samples. Those samples ended before the knockout and showed little of the cold compilation cost. The next measurement needed to follow an Arcade round through combat and into the result sequence.

## Verification

Replayed the European v2.00 Arcade save from slot 4 in the browser at 2× with the JavaScript dynarec and separate CPU and GE workers. The profiler counted actual presented buffers every 250 milliseconds. The opponent fought through the knockout, and the player continued into the next round. The complete integration suite ran concurrently on the same host, which limits comparisons between close scores.

| Sample | Presented FPS |
| --- | ---: |
| Cold, first 16 seconds | 50.55 |
| Cold, 64-second recording | 54.89 |
| Warm, first 44 seconds of the same replay | 59.82 |
| Warm, 64-second recording | 58.67 |

Both long recordings contained a short sequence near 30 FPS around the knockout. In two consecutive seconds of the warm run, the guest queued 30 GE lists and the renderer presented 30 frames per second, while the PSP clock advanced one second per second. During active fighting the guest normally queued 60 lists per second. The renderer kept up with the guest list cadence through the knockout.

## Investigation notes

- In an 18-second cold run, the CPU scheduler spent 17.37 seconds executing tasks. Host-only GE waits accounted for 0.26 seconds. The synchronous GE enqueue calls generally took about 5–7 milliseconds per second in aggregate. The scheduler measurement includes time waiting synchronously and time descheduled by the host.
- A decoded-instruction cache hit on about 49% of requests. The existing dispatch already spent little time decoding, and the prototype went from 52.77 to 52.55 FPS over 18 seconds. It was discarded.
- Expanding the host clock's recovery window from 32 to 128 milliseconds went from 52.38 to 50.66 FPS. Inlining the unprefixed VFPU transform in a temporary build produced 50.33 FPS. Neither experiment showed a throughput benefit. The production emulator was left unchanged.
- Guest PCs sampled at scheduler deadlines included matrix and vector instructions alongside integer and scalar floating-point code. The samples indicated several execution paths rather than one dominant instruction or a single busy-wait loop.
- The full test run reported a scheduling mismatch in `threads/scheduling/callcosts`. The current revision and the revision before player integration both passed that case when run on their own.
- All 18 graphics case failures observed in that run reproduced on `7125ec6`, before browser player integration.

## Execution metadata

- Date: 2026-12-19
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
