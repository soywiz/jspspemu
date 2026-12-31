# Separate WebGPU submission costs from display-list reply latency

## Change

The shader profile reports time in GE geometry encoding and submission, waits for an earlier GE queue fence, waits for a mapped framebuffer readback, and acquisition of the current canvas texture. Canvas texture acquisition is also included in the existing canvas submission total. Geometry encoding and submission excludes explicit waits on promises. The recorded times are wall-clock intervals and can include work inside browser API calls. Work that completes after a capture stops is excluded from a later capture.

## Physical iPhone

Replayed the European WipEout Pulse Moa Therma White checkpoint on an iPhone 16e in Safari. The tests used split workers, Wasm, no presentation filters, and 120 guest VBlanks starting at 5,461. A temporary diagnostic collected host times without GPU timestamp queries. All measured Wasm passes reported zero JavaScript dynarec compilations and zero Wasm failures.

| Render scale | Warm presented FPS | GE encode and submit | Earlier GE queue fence waits | Canvas texture acquisition | Canvas submission |
| --- | ---: | ---: | ---: | ---: | ---: |
| 1× | 39.1 | 1,019.7 ms | 1.7 ms | 1.1 ms | 7.6 ms |
| 4× | 12.3 | 1,462.5 ms | 2.9 ms | 1.1 ms | 10.3 ms |

Neither pass recorded a mapped framebuffer wait. A separate 4× test measured 13.0 FPS at normal speed and 10.5 FPS in turbo. It measured 6.81 and 9.31 seconds of CPU-side waits on synchronous GE replies, respectively, out of 8.75 and 11.15 seconds of elapsed replay. Turbo did not recover throughput in that comparison.

A matched normal-speed 4× repeat separately timestamped entry to the GE's ordered request handler and the shared reply. For requests that waited at least 2 ms and had a matching port timestamp, `enqueue` spent 1,920.0 ms waiting for handler entry, 2.7 ms in the handler before its reply, and 1.3 ms waking after the reply. The corresponding `stall` totals were 3,717.4, 2.0, and 3.2 ms. Handler entry can be delayed by work already queued on the GE worker. The browser component responsible for the dispatch delay remains unresolved.

Waking the GE explicitly after posting each blocking command reached 13.7 FPS warm, compared with 15.4 FPS in the instrumented control. The longest interval in its first run was 266 ms, compared with 291.8 ms in the control. The change did not improve sustained throughput in that sample and stayed outside production.

Moving VBlank presentation to a separate timer task stalled on the phone. Headless WebKit then reported 234 canvas presentations for 120 guest VBlanks in a warm repeat, which changed the normal presentation cadence. That prototype was discarded.

A unified CPU and GE worker avoids the worker-to-worker requests. Its last warm replay reached 120 guest VBlanks in 2.26 seconds, with 36 WebGPU presentations and 38 total visible presentations. The split CPU and GE workers presented 115 images in the sampled range. A higher guest VBlank rate on the unified worker therefore did not establish equivalent rendered progress. Automatic worker selection stayed in place.

## Verification

- The two regressions failed on the previous build. The new build counts a blocking fence and a mapped readback separately and does not count a wait from a stopped capture in its replacement.
- The build, 1,811 unit checks, 15 server checks, and three Wasm PSP fixtures covering render target copies, overlapping transfers, and lines passed.
- The Sprite demo rendered 115 frames in each two-second instrumented capture in WebKit and Chrome headless. Both browsers returned GPU timestamps, geometry encoding timings, and one measured canvas acquisition per measured canvas submission.

## Execution metadata

- Date `2026-12-31`
- Provider OpenAI
- Model `Unavailable (not exposed by runtime)`
