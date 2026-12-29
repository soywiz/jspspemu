# Start WebKit GE work as soon as the enqueue is acknowledged

## Investigation

Measured two six-second windows in the Chains of Olympus menu on each browser at 4× with the Wasm CPU and textures set to native size. Each window advanced 360 guest vblanks. The menu sessions started independently. Safari 27.2 used the installed browser, and Chrome used an isolated headless session on the same host. Both reported zero generated JavaScript regions and zero Wasm failures.

| Browser and path | Presented FPS | Median enqueue to first decode | Median enqueue to FINISH | Median measured GE decode |
| --- | ---: | ---: | ---: | ---: |
| Safari, original | 26.3–27.7 | 24.28–25.28 ms | 33.78–34.80 ms | 9.20–9.40 ms |
| Safari, immediate advance | 35.1–36.3 | 0.04 ms | 22.08–23.60 ms | 9.66–10.48 ms |
| Chrome, original | 59.7–59.9 | 0.04 ms | 6.65–7.77 ms | 6.01–6.14 ms |

The original Safari runs spent about 112–133 ms inside the instrumented synchronous WebGPU methods over six seconds. `queue.submit` accounted for about 10 ms of that time. The driver awaited previous submission fences for roughly 3 ms total. Raw asynchronous mapping and fence durations overlapped the GE work and were measured separately. The GE worker often waited more than one refresh between acknowledging a list and first running it. The direct advance removed that initial gap. The time between render barriers still contributes to Safari's remaining difference.

## Change

On WebKit, acknowledge the enqueue through the shared mailbox, then advance the list if it is the current tail-enqueued list. The existing runner still checks stalls, render dependencies and callback completion. The port handler reports a decode error without replacing the acknowledgement already published to the CPU worker.

## Verification

- The new regression failed with the old deferred path and passes when FINISH is dispatched after the enqueue result is visible.
- The build, 1,457 unit tests and 14 local server tests passed. Eight GE fixtures covering queue, context, break, callbacks, interrupt suspension and enqueue parameters passed on both Wasm and the interpreter.
- The native browser comparison exercised an instrumented version of the same enqueue ordering. The production bundle restored the slot 3 menu checkpoint in headless WebKit and presented 83 images over 120 guest vblanks. The median time to first decode was 0.04 ms.

## Execution metadata

- Date 2026-12-29
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
